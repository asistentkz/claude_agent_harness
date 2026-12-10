package httpx

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

func decodeError(t *testing.T, body string) ErrorBody {
	t.Helper()
	var b ErrorBody
	if err := json.Unmarshal([]byte(body), &b); err != nil {
		t.Fatalf("body is not the error shape: %v: %s", err, body)
	}
	return b
}

func TestFaultAnswersHonest500WithRequestID(t *testing.T) {
	before := FaultCount("db_unavailable")
	h := WithRequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		Fault(w, r, "db_unavailable", errors.New("dial tcp: password=hunter2 refused"))
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/x", nil))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type = %q", ct)
	}
	b := decodeError(t, rec.Body.String())
	if b.Error != CodeInternal {
		t.Fatalf("error = %q, want %q", b.Error, CodeInternal)
	}
	if b.RequestID == "" || b.RequestID != rec.Header().Get("X-Request-Id") {
		t.Fatalf("request_id = %q, header = %q", b.RequestID, rec.Header().Get("X-Request-Id"))
	}
	if strings.Contains(rec.Body.String(), "hunter2") || strings.Contains(rec.Body.String(), "dial tcp") {
		t.Fatalf("internal error leaked to the client: %s", rec.Body.String())
	}
	if got := FaultCount("db_unavailable") - before; got != 1 {
		t.Fatalf("fault counter grew by %v, want 1", got)
	}
}

func TestJSONWritesServerCodes(t *testing.T) {
	rec := httptest.NewRecorder()
	JSON(rec, http.StatusServiceUnavailable, map[string]string{"status": "down"})
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"status":"down"`) {
		t.Fatalf("body = %s", rec.Body.String())
	}
}

func TestRejectUsesTheErrorShape(t *testing.T) {
	h := WithRequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		Reject(w, r, http.StatusBadRequest, "bad_input", "login is empty")
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/", nil))

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	b := decodeError(t, rec.Body.String())
	if b.Error != "bad_input" || b.Message != "login is empty" || b.RequestID == "" {
		t.Fatalf("body = %+v", b)
	}
}

func TestRecoverTurnsPanicIntoHonest500(t *testing.T) {
	before := FaultCount("panic")
	h := WithRequestID(Recover(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") })))
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500: a panic must not look like success", rec.Code)
	}
	b := decodeError(t, rec.Body.String())
	if b.Error != CodeInternal || b.RequestID == "" {
		t.Fatalf("body = %+v", b)
	}
	if strings.Contains(rec.Body.String(), "boom") {
		t.Fatalf("panic value leaked: %s", rec.Body.String())
	}
	if FaultCount("panic")-before != 1 {
		t.Fatal("panic not counted")
	}
}

func TestRecoverLogsTheStack(t *testing.T) {
	var buf strings.Builder
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(prev)

	h := Recover(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") }))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))

	if !strings.Contains(buf.String(), "httpx_test.go") {
		t.Fatalf("no stack in the log: %s", buf.String())
	}
}

func TestRecoverLetsAbortHandlerThrough(t *testing.T) {
	defer func() {
		if v := recover(); v != http.ErrAbortHandler {
			t.Fatalf("recovered %v, want http.ErrAbortHandler re-panicked", v)
		}
	}()
	h := Recover(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) }))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
}

func TestRequestIDIsGeneratedNotTrusted(t *testing.T) {
	var seen []string
	h := WithRequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, RequestID(r.Context()))
	}))
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set("X-Request-Id", "attacker-chosen")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if got := rec.Header().Get("X-Request-Id"); got == "" || got == "attacker-chosen" || got != seen[i] {
			t.Fatalf("header %q, context %q", got, seen[i])
		}
	}
	if seen[0] == seen[1] {
		t.Fatal("two requests got the same id")
	}
}

func TestSecurityHeaders(t *testing.T) {
	h := SecurityHeaders(false)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	want := map[string]string{
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy":        "no-referrer",
		"X-Frame-Options":        "DENY",
	}
	for k, v := range want {
		if got := rec.Header().Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	if got := rec.Header().Get("Strict-Transport-Security"); got != "" {
		t.Errorf("HSTS over plain http (dev): %q", got)
	}
}

func TestSecurityHeadersAddHSTSWhenSecure(t *testing.T) {
	h := SecurityHeaders(true)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if got := rec.Header().Get("Strict-Transport-Security"); got != "max-age=31536000" {
		t.Fatalf("Strict-Transport-Security = %q, want max-age=31536000", got)
	}
}

func TestFaultLogsTheRouteNotThePath(t *testing.T) {
	var buf strings.Builder
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(prev)

	r := chi.NewRouter()
	r.Get("/invite/{token}", func(w http.ResponseWriter, r *http.Request) { Fault(w, r, "test", errors.New("boom")) })
	r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/invite/SECRET-TOKEN-123", nil))

	if strings.Contains(buf.String(), "SECRET-TOKEN-123") {
		t.Fatalf("the token from the path reached the log: %s", buf.String())
	}
	if !strings.Contains(buf.String(), "route=/invite/{token}") {
		t.Fatalf("no route template in the log: %s", buf.String())
	}
}

func TestWantsJSON(t *testing.T) {
	for _, tc := range []struct {
		path, accept string
		want         bool
	}{
		{"/api/items", "", true},
		{"/api", "text/html", true},
		{"/login", "application/json", true},
		{"/login", "text/html,application/xhtml+xml", false},
		{"/", "", false},
		{"/apiary", "", false},
	} {
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		if tc.accept != "" {
			req.Header.Set("Accept", tc.accept)
		}
		if got := WantsJSON(req); got != tc.want {
			t.Errorf("%s Accept %q: WantsJSON = %v, want %v", tc.path, tc.accept, got, tc.want)
		}
	}
}

func TestErrorPagesForBrowsersJSONForAPI(t *testing.T) {
	page := func(w http.ResponseWriter, _ *http.Request, status int) bool {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, "<p>page "+strconv.Itoa(status)+"</p>")
		return true
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/reject", func(w http.ResponseWriter, r *http.Request) { Reject(w, r, http.StatusForbidden, "forbidden", "") })
	mux.HandleFunc("/fault", func(w http.ResponseWriter, r *http.Request) { Fault(w, r, "test", errors.New("boom")) })
	mux.HandleFunc("/api/reject", func(w http.ResponseWriter, r *http.Request) {
		Reject(w, r, http.StatusTooManyRequests, "rate_limited", "")
	})
	h := WithErrorPages(page)(mux)

	for _, tc := range []struct {
		path, accept string
		status       int
		html         bool
	}{
		{"/reject", "text/html", 403, true},
		{"/fault", "", 500, true},
		{"/reject", "application/json", 403, false},
		{"/api/reject", "text/html", 429, false},
	} {
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		req.Header.Set("Accept", tc.accept)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.status {
			t.Errorf("%s: status = %d, want %d", tc.path, rec.Code, tc.status)
		}
		isHTML := strings.HasPrefix(rec.Header().Get("Content-Type"), "text/html")
		if isHTML != tc.html {
			t.Errorf("%s Accept %q: html = %v, want %v (%s)", tc.path, tc.accept, isHTML, tc.html, rec.Body.String())
		}
	}

	// a page that cannot render falls back to JSON
	broken := WithErrorPages(func(http.ResponseWriter, *http.Request, int) bool { return false })(mux)
	rec := httptest.NewRecorder()
	broken.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/reject", nil))
	if decodeError(t, rec.Body.String()).Error != "forbidden" {
		t.Fatalf("fallback is not JSON: %s", rec.Body.String())
	}
}

func TestLimitBody(t *testing.T) {
	var read error
	h := LimitBody(10)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, read = io.ReadAll(r.Body)
	}))

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(strings.Repeat("a", 11))))
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("declared length: status = %d, want 413", rec.Code)
	}

	req := httptest.NewRequest(http.MethodPost, "/", io.MultiReader(strings.NewReader(strings.Repeat("a", 11))))
	req.ContentLength = -1
	h.ServeHTTP(httptest.NewRecorder(), req)
	if read == nil {
		t.Fatal("undeclared length: body over the cap was read in full")
	}
}

func TestDeadlineSetsContextDeadline(t *testing.T) {
	var has bool
	h := Deadline(time.Second)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, has = r.Context().Deadline()
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
	if !has {
		t.Fatal("no deadline on request context")
	}
}

func TestClientIP(t *testing.T) {
	trusted := []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}
	tests := []struct {
		name, remote, xff, want string
	}{
		{"direct client, header ignored", "203.0.113.7:5000", "198.51.100.4", "203.0.113.7"},
		{"behind proxy", "127.0.0.1:5000", "198.51.100.9", "198.51.100.9"},
		{"spoofed left part ignored", "127.0.0.1:5000", "192.0.2.4, 198.51.100.9", "198.51.100.9"},
		{"behind proxy, no header", "127.0.0.1:5000", "", "127.0.0.1"},
		{"garbage header", "127.0.0.1:5000", "not-an-ip", "127.0.0.1"},
	}
	t.Run("second header line is read", func(t *testing.T) {
		var got netip.Addr
		h := ClientIP(trusted)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			got = ClientAddr(r.Context())
		}))
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.RemoteAddr = "127.0.0.1:5000"
		req.Header.Add("X-Forwarded-For", "192.0.2.4")
		req.Header.Add("X-Forwarded-For", "198.51.100.9")
		h.ServeHTTP(httptest.NewRecorder(), req)
		if got.String() != "198.51.100.9" {
			t.Fatalf("ip = %s: the client's own line was believed", got)
		}
	})
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got netip.Addr
			h := ClientIP(trusted)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				got = ClientAddr(r.Context())
			}))
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.RemoteAddr = tt.remote
			if tt.xff != "" {
				req.Header.Set("X-Forwarded-For", tt.xff)
			}
			h.ServeHTTP(httptest.NewRecorder(), req)
			if got.String() != tt.want {
				t.Fatalf("ip = %s, want %s", got, tt.want)
			}
		})
	}
}

func TestLimiterRejectsBeforeHandler(t *testing.T) {
	calls := 0
	l := NewLimiter(60, 2, func(*http.Request) string { return "same" })
	h := l.Middleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls++ }))

	codes := []int{}
	for i := 0; i < 3; i++ {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
		codes = append(codes, rec.Code)
		if rec.Code == http.StatusTooManyRequests {
			n, err := strconv.Atoi(rec.Header().Get("Retry-After"))
			if err != nil || n < 1 {
				t.Fatalf("429 with Retry-After %q, want whole seconds >= 1", rec.Header().Get("Retry-After"))
			}
		}
	}
	if codes[2] != http.StatusTooManyRequests {
		t.Fatalf("codes = %v, want third 429", codes)
	}
	if calls != 2 {
		t.Fatalf("handler ran %d times, want 2", calls)
	}
}

func TestLimiterKeysAreIndependent(t *testing.T) {
	key := "a"
	l := NewLimiter(60, 1, func(*http.Request) string { return key })
	h := l.Middleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))

	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
	key = "b"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("other key limited: %d", rec.Code)
	}

	l.Sweep(-time.Second)
	if len(l.buckets) != 0 {
		t.Fatalf("sweep left %d buckets", len(l.buckets))
	}
}

func TestByIPGroupsIPv6ByNetwork(t *testing.T) {
	key := func(addr string) string {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r = r.WithContext(context.WithValue(r.Context(), clientIPKey, netip.MustParseAddr(addr)))
		return ByIP(r)
	}
	if key("2001:db8::1") != key("2001:db8::ffff") {
		t.Fatal("one IPv6 client got two buckets")
	}
	if key("2001:db8::1") == key("2001:db8:0:1::1") {
		t.Fatal("two IPv6 networks share a bucket")
	}
	if key("203.0.113.7") != "203.0.113.7" {
		t.Fatalf("ipv4 key = %q", key("203.0.113.7"))
	}
}

func TestHealthz(t *testing.T) {
	rec := httptest.NewRecorder()
	Healthz(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
}

func TestReadyz(t *testing.T) {
	ok := Check{Name: "db", Run: func(context.Context) error { return nil }}
	bad := Check{Name: "db", Run: func(context.Context) error { return errors.New("down: password=hunter2") }}

	rec := httptest.NewRecorder()
	Readyz(ok)(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("ok: %d %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	Readyz(ok, bad)(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("db down: status = %d, want 503", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"db"`) || strings.Contains(rec.Body.String(), "hunter2") {
		t.Fatalf("body must name the check and hide the error: %s", rec.Body.String())
	}
}

func TestMetricsExposeFaults(t *testing.T) {
	CountFault("metrics_probe")
	rec := httptest.NewRecorder()
	MetricsHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `app_faults_total{class="metrics_probe"}`) {
		t.Fatalf("metrics: %d\n%s", rec.Code, rec.Body.String())
	}
}
