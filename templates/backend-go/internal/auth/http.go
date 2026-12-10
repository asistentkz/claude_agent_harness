package auth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"product/internal/httpx"
)

type ctxKey struct{}

// FromContext returns the signed-in user put there by Session.
func FromContext(ctx context.Context) (Current, bool) {
	cur, ok := ctx.Value(ctxKey{}).(Current)
	return cur, ok
}

// CookieName is "__Host-sid" with Secure: the prefix makes the browser
// refuse the cookie from plain http or with a Domain, so a sibling subdomain
// cannot plant a session.
func (s *Service) CookieName() string {
	if s.secure {
		return "__Host-sid"
	}
	return "sid"
}

func (s *Service) preCookieName() string {
	if s.secure {
		return "__Host-csrf"
	}
	return "csrf"
}

func (s *Service) SetSessionCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{ //nolint:gosec // Secure is off only in dev over plain http (config.SecureCookies)
		Name:     s.CookieName(),
		Value:    token,
		Path:     "/",
		MaxAge:   int(SessionMaxAge / time.Second),
		HttpOnly: true,
		Secure:   s.secure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Service) ClearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{ //nolint:gosec // Secure is off only in dev over plain http (config.SecureCookies)
		Name:     s.CookieName(),
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   s.secure,
		SameSite: http.SameSiteLaxMode,
	})
}

// Session resolves the session cookie and puts the user into the context.
// A dead cookie is cleared and the request goes on as anonymous; a store
// failure is an honest 500, not a silent sign-out.
func (s *Service) Session(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(s.CookieName())
		if err == nil && c.Value != "" {
			cur, err := s.Authenticate(r.Context(), c.Value)
			switch {
			case err == nil:
				w.Header().Set("Cache-Control", "no-store")
				r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, cur))
			case errors.Is(err, ErrNoSession):
				s.ClearSessionCookie(w)
			default:
				httpx.Fault(w, r, "auth_session", err)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// CSRF requires a token on every method except GET, HEAD and OPTIONS: the
// session's token for a signed-in user, the signed pre-session token for an
// anonymous one (the sign-in form). SameSite=Lax is a second line, not this.
func (s *Service) CSRF(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			next.ServeHTTP(w, r)
			return
		}
		var want string
		if cur, ok := FromContext(r.Context()); ok {
			want = cur.Session.CSRFToken
		} else {
			want, _ = s.preSessionToken(r)
		}
		got := r.Header.Get(CSRFHeader)
		if got == "" {
			got = r.PostFormValue(CSRFField)
		}
		if want == "" || got == "" || subtle.ConstantTimeCompare([]byte(got), []byte(want)) != 1 {
			httpx.Reject(w, r, http.StatusForbidden, "forbidden", "")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// CSRFToken is the token a page puts into its forms. An anonymous visitor
// gets a pre-session token in a signed cookie; it stays the same while
// valid, so two open forms do not break each other.
func (s *Service) CSRFToken(w http.ResponseWriter, r *http.Request) string {
	if cur, ok := FromContext(r.Context()); ok {
		return cur.Session.CSRFToken
	}
	if tok, ok := s.preSessionToken(r); ok {
		return tok
	}
	tok, err := newToken()
	if err != nil {
		return ""
	}
	exp := strconv.FormatInt(s.now().Add(PreSessionTTL).Unix(), 10)
	http.SetCookie(w, &http.Cookie{ //nolint:gosec // Secure is off only in dev over plain http (config.SecureCookies)
		Name:     s.preCookieName(),
		Value:    tok + "." + exp + "." + s.sign(tok+"."+exp),
		Path:     "/",
		MaxAge:   int(PreSessionTTL / time.Second),
		HttpOnly: true,
		Secure:   s.secure,
		SameSite: http.SameSiteLaxMode,
	})
	return tok
}

// preSessionToken reads the pre-session cookie: token.expiry.signature.
func (s *Service) preSessionToken(r *http.Request) (string, bool) {
	c, err := r.Cookie(s.preCookieName())
	if err != nil {
		return "", false
	}
	payload, sig, ok := cutLast(c.Value, ".")
	if !ok || !hmac.Equal([]byte(sig), []byte(s.sign(payload))) {
		return "", false
	}
	tok, exp, ok := strings.Cut(payload, ".")
	if !ok || tok == "" {
		return "", false
	}
	unix, err := strconv.ParseInt(exp, 10, 64)
	if err != nil || !s.now().Before(time.Unix(unix, 0)) {
		return "", false
	}
	return tok, true
}

func (s *Service) sign(payload string) string {
	m := hmac.New(sha256.New, s.secret)
	m.Write([]byte("pre-session-csrf\x00" + payload))
	return hex.EncodeToString(m.Sum(nil))
}

func cutLast(v, sep string) (string, string, bool) {
	i := strings.LastIndex(v, sep)
	if i < 0 {
		return "", "", false
	}
	return v[:i], v[i+len(sep):], true
}

// RequireUser sends an anonymous browser to the sign-in page; an API call
// (httpx.WantsJSON) gets 401 in the common error shape, since a redirect to
// an HTML page means nothing to a script.
func (s *Service) RequireUser(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := FromContext(r.Context()); !ok {
			if httpx.WantsJSON(r) {
				httpx.Reject(w, r, http.StatusUnauthorized, "unauthorized", "")
				return
			}
			http.Redirect(w, r, "/login", http.StatusSeeOther)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// RequireAdmin checks the role on the server; a hidden button is no guard.
func (s *Service) RequireAdmin(next http.Handler) http.Handler {
	return s.RequireUser(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cur, _ := FromContext(r.Context()); cur.User.Role != RoleAdmin {
			httpx.Reject(w, r, http.StatusForbidden, "forbidden", "")
			return
		}
		next.ServeHTTP(w, r)
	}))
}
