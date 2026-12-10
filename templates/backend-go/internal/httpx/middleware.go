package httpx

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/netip"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

type ctxKey int

const (
	requestIDKey ctxKey = iota
	clientIPKey
	errorPageKey
)

func RequestID(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey).(string)
	return id
}

// WithRequestID gives every request an id for the logs and the error body.
// An incoming X-Request-Id is not trusted: a client could plant one to mix
// its requests into someone else's log trail.
func WithRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b := make([]byte, 8)
		_, _ = rand.Read(b)
		id := hex.EncodeToString(b)
		w.Header().Set("X-Request-Id", id)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), requestIDKey, id)))
	})
}

// Recover turns a handler panic into an honest 500. The stack goes to the
// log: without it "nil pointer dereference" names no line.
func Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				if v == http.ErrAbortHandler {
					panic(v)
				}
				Fault(w, r, "panic", fmt.Errorf("%v\n%s", v, debug.Stack()))
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// SecurityHeaders: no MIME sniffing, no framing (clickjacking), no Referer
// (invite links carry a token in the path), and a CSP that allows only own
// scripts and styles, so injected markup cannot run. secure (the site is
// served over https, config.SecureCookies) adds HSTS: the browser then never
// tries plain http for the site, where a session cookie could be stripped.
func SecurityHeaders(secure bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("Referrer-Policy", "no-referrer")
			h.Set("X-Frame-Options", "DENY")
			h.Set("Content-Security-Policy",
				"default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
			if secure {
				h.Set("Strict-Transport-Security", "max-age=31536000")
			}
			next.ServeHTTP(w, r)
		})
	}
}

// LimitBody caps the request body. Handlers that parse heavy input cap it
// again, tighter, before any expensive work.
func LimitBody(maxBytes int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.ContentLength > maxBytes {
				Reject(w, r, http.StatusRequestEntityTooLarge, "too_large", "")
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
			next.ServeHTTP(w, r)
		})
	}
}

// Deadline bounds every request through its context, so a slow query is
// cancelled instead of holding a connection.
func Deadline(d time.Duration) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx, cancel := context.WithTimeout(r.Context(), d)
			defer cancel()
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// ClientIP resolves the caller's address. X-Forwarded-For is read only when
// the direct peer is a trusted proxy, and then from the right: the left part
// is whatever the client chose to send. Every header line counts, in order:
// a proxy may add its own line instead of extending the client's.
//
// nginx must pass the address on:
//
//	proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
func ClientIP(trusted []netip.Prefix) func(http.Handler) http.Handler {
	isTrusted := func(a netip.Addr) bool {
		for _, p := range trusted {
			if p.Contains(a) {
				return true
			}
		}
		return false
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ip := peerAddr(r.RemoteAddr)
			if ip.IsValid() && isTrusted(ip) {
				hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
				for i := len(hops) - 1; i >= 0; i-- {
					hop, err := netip.ParseAddr(strings.TrimSpace(hops[i]))
					if err != nil {
						break
					}
					ip = hop.Unmap()
					if !isTrusted(ip) {
						break
					}
				}
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), clientIPKey, ip)))
		})
	}
}

// ClientAddr is the address ClientIP resolved; invalid without ClientIP.
func ClientAddr(ctx context.Context) netip.Addr {
	ip, _ := ctx.Value(clientIPKey).(netip.Addr)
	return ip
}

func peerAddr(remote string) netip.Addr {
	ap, err := netip.ParseAddrPort(remote)
	if err != nil {
		ip, _ := netip.ParseAddr(remote)
		return ip.Unmap()
	}
	return ap.Addr().Unmap()
}

// Limiter is a token bucket per key. It runs before the handler, so a caller
// over the limit costs nothing but a map lookup.
type Limiter struct {
	perSecond rate.Limit
	burst     int
	key       func(*http.Request) string

	mu      sync.Mutex
	buckets map[string]*bucket
}

type bucket struct {
	lim  *rate.Limiter
	seen time.Time
}

// ByIP keys the limit on the resolved client address (needs ClientIP first).
// An IPv6 client owns a whole /64, so the key is the /64, not the address.
//
// An office or a mobile operator puts many people behind one address: keep
// IP limits for anonymous addresses, with room for a whole team, and limit
// signed-in calls per user.
func ByIP(r *http.Request) string {
	ip := ClientAddr(r.Context())
	if ip.Is6() && !ip.Is4In6() {
		if p, err := ip.Prefix(64); err == nil {
			return p.String()
		}
	}
	return ip.String()
}

// NewLimiter: perMinute requests on average, burst at once.
func NewLimiter(perMinute float64, burst int, key func(*http.Request) string) *Limiter {
	return &Limiter{
		perSecond: rate.Limit(perMinute / 60),
		burst:     burst,
		key:       key,
		buckets:   map[string]*bucket{},
	}
}

func (l *Limiter) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if wait, ok := l.allow(l.key(r)); !ok {
			w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
			Reject(w, r, http.StatusTooManyRequests, "rate_limited", "")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// allow takes a token, or says how long to wait. A refused request returns
// its token under the same lock, so refusals do not stretch the wait.
func (l *Limiter) allow(key string) (time.Duration, bool) {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{lim: rate.NewLimiter(l.perSecond, l.burst)}
		l.buckets[key] = b
	}
	b.seen = now
	res := b.lim.ReserveN(now, 1)
	if !res.OK() {
		return time.Minute, false
	}
	if d := res.DelayFrom(now); d > 0 {
		res.CancelAt(now)
		return d, false
	}
	return 0, true
}

// Sweep drops buckets idle longer than idle; run it from a background ticker
// so the map does not grow with every address ever seen.
func (l *Limiter) Sweep(idle time.Duration) {
	cutoff := time.Now().Add(-idle)
	l.mu.Lock()
	defer l.mu.Unlock()
	for k, b := range l.buckets {
		if b.seen.Before(cutoff) {
			delete(l.buckets, k)
		}
	}
}
