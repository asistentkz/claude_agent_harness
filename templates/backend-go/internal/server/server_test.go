package server

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"product/internal/auth"
	"product/internal/auth/authtest"
	"product/internal/config"
	"product/internal/httpx"
	"product/internal/web"
)

func testDeps(t *testing.T, withAuth bool) Deps {
	t.Helper()
	pages, err := web.New(os.DirFS(filepath.Join("..", "..", "web")))
	if err != nil {
		t.Fatal(err)
	}
	d := Deps{
		Config: config.Config{
			Env:            config.EnvTest,
			TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")},
		},
		IPLimit: httpx.NewLimiter(60, 10, httpx.ByIP),
		Pages:   pages,
	}
	if withAuth {
		svc, err := auth.New(auth.Config{Store: authtest.NewMemStore(), Hasher: &authtest.Hasher{},
			Secret: []byte("0123456789abcdef0123456789abcdef"), Secure: true})
		if err != nil {
			t.Fatal(err)
		}
		d.Auth = svc
	}
	return d
}

func status(h http.Handler, method, path string) int {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, path, nil))
	return rec.Code
}

func TestServiceAddresses(t *testing.T) {
	d := testDeps(t, true)
	routers := map[string]http.Handler{"public": Router(d), "internal": InternalRouter(d)}
	want := map[string]map[string]int{
		"public":   {"/healthz": 200, "/readyz": 404, "/metrics": 404},
		"internal": {"/healthz": 200, "/readyz": 200, "/metrics": 200},
	}
	for name, h := range routers {
		for path, code := range want[name] {
			if got := status(h, http.MethodGet, path); got != code {
				t.Errorf("%s %s: status = %d, want %d", name, path, got, code)
			}
		}
	}
}

func TestReadyzFailsWhenACheckFails(t *testing.T) {
	d := testDeps(t, false)
	d.Checks = []httpx.Check{{Name: "db", Run: func(context.Context) error { return errors.New("down") }}}
	if got := status(InternalRouter(d), http.MethodGet, "/readyz"); got != http.StatusServiceUnavailable {
		t.Fatalf("/readyz with the database down: status = %d, want 503", got)
	}
	if got := status(Router(d), http.MethodGet, "/healthz"); got != http.StatusOK {
		t.Fatalf("/healthz must not depend on the database: status = %d", got)
	}
}

func TestPublicRouterMiddleware(t *testing.T) {
	rec := httptest.NewRecorder()
	Router(testDeps(t, true)).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Header().Get("X-Request-Id") == "" {
		t.Error("no X-Request-Id: request id middleware is not wired")
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Error("no security headers on the public router")
	}
}

func TestHSTSOnlyWhenServedOverHTTPS(t *testing.T) {
	secure := testDeps(t, false)
	plain := testDeps(t, false)
	plain.Config.Env, plain.Config.PublicURL = config.EnvDev, "http://localhost:8080"
	for name, tc := range map[string]struct {
		d    Deps
		want string
	}{"test env": {secure, "max-age=31536000"}, "dev over http": {plain, ""}} {
		rec := httptest.NewRecorder()
		Router(tc.d).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
		if got := rec.Header().Get("Strict-Transport-Security"); got != tc.want {
			t.Errorf("%s: Strict-Transport-Security = %q, want %q", name, got, tc.want)
		}
	}
}

func TestErrorsAreAPageForBrowsersAndJSONForAPI(t *testing.T) {
	h := Router(testDeps(t, true))
	post := func(accept string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/login", strings.NewReader("login=a&password=b"))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Accept", accept)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	page := post("text/html")
	if page.Code != http.StatusForbidden || !strings.HasPrefix(page.Header().Get("Content-Type"), "text/html") ||
		!strings.Contains(page.Body.String(), `data-qa="screen_error"`) {
		t.Fatalf("CSRF refusal for a browser: %d %q\n%s", page.Code, page.Header().Get("Content-Type"), page.Body.String())
	}
	if id := page.Header().Get("X-Request-Id"); id == "" || !strings.Contains(page.Body.String(), id) {
		t.Fatalf("error page does not show the request id %q", id)
	}

	api := post("application/json")
	if api.Code != http.StatusForbidden || !strings.HasPrefix(api.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("CSRF refusal for an API client: %d %q", api.Code, api.Header().Get("Content-Type"))
	}

	var limited *httptest.ResponseRecorder
	for range 20 {
		if limited = post("text/html"); limited.Code == http.StatusTooManyRequests {
			break
		}
	}
	if limited.Code != http.StatusTooManyRequests || !strings.Contains(limited.Body.String(), `data-qa="screen_error"`) ||
		limited.Header().Get("Retry-After") == "" {
		t.Fatalf("rate limit for a browser: %d\n%s", limited.Code, limited.Body.String())
	}
}

func TestSignInRoutesFollowAuth(t *testing.T) {
	with, without := Router(testDeps(t, true)), Router(testDeps(t, false))
	if got := status(with, http.MethodGet, "/login"); got != http.StatusOK {
		t.Fatalf("with auth: GET /login = %d, want 200", got)
	}
	if got := status(without, http.MethodGet, "/login"); got != http.StatusNotFound {
		t.Fatalf("without a database there is no sign-in: GET /login = %d, want 404", got)
	}
}

func TestNoSelfRegistration(t *testing.T) {
	h := Router(testDeps(t, true))
	for _, path := range []string{"/register", "/signup", "/api/register"} {
		for _, m := range []string{http.MethodGet, http.MethodPost} {
			if got := status(h, m, path); got != http.StatusNotFound && got != http.StatusMethodNotAllowed && got != http.StatusForbidden {
				t.Errorf("%s %s: status = %d, want no such route", m, path, got)
			}
		}
	}
}

func TestRunStopsAllAppsWhenOneFails(t *testing.T) {
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()

	err = Run(context.Background(), time.Second,
		App{Addr: "127.0.0.1:0", Handler: http.NotFoundHandler()},
		App{Addr: busy.Addr().String(), Handler: http.NotFoundHandler()},
	)
	if err == nil {
		t.Fatal("Run started with a port already taken")
	}
}

func TestRunServesBothAddressesAndStops(t *testing.T) {
	pub, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	internal, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	pubAddr, intAddr := pub.Addr().String(), internal.Addr().String()
	pub.Close()
	internal.Close()

	d := testDeps(t, false)
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, time.Second, App{Addr: pubAddr, Handler: Router(d)}, App{Addr: intAddr, Handler: InternalRouter(d)})
	}()

	get := func(addr, path string) int {
		deadline := time.Now().Add(3 * time.Second)
		for {
			res, err := http.Get("http://" + addr + path)
			if err == nil {
				res.Body.Close()
				return res.StatusCode
			}
			if time.Now().After(deadline) {
				t.Fatalf("GET %s%s: %v", addr, path, err)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	if got := get(pubAddr, "/healthz"); got != 200 {
		t.Errorf("public /healthz = %d", got)
	}
	if got := get(intAddr, "/readyz"); got != 200 {
		t.Errorf("internal /readyz = %d", got)
	}
	if got := get(pubAddr, "/readyz"); got != 404 {
		t.Errorf("public /readyz = %d, want 404", got)
	}

	stop()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Run after stop: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return after the context ended")
	}
}

func TestGracefulStopFinishesRequestInFlight(t *testing.T) {
	started := make(chan struct{})
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		time.Sleep(200 * time.Millisecond)
		_, _ = io.WriteString(w, "saved")
	})

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, ln, h, 5*time.Second) }()

	type result struct {
		body string
		err  error
	}
	got := make(chan result, 1)
	go func() {
		res, err := http.Get("http://" + ln.Addr().String())
		if err != nil {
			got <- result{err: err}
			return
		}
		defer res.Body.Close()
		b, err := io.ReadAll(res.Body)
		got <- result{string(b), err}
	}()

	<-started
	stop()

	r := <-got
	if r.err != nil || r.body != "saved" {
		t.Fatalf("request in flight was cut: body=%q err=%v", r.body, r.err)
	}
	if err := <-done; err != nil {
		t.Fatalf("Serve: %v", err)
	}
}

func TestGracefulStopRefusesNewConnections(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, ln, http.NotFoundHandler(), time.Second) }()
	stop()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if res, err := http.Get("http://" + addr); err == nil {
		res.Body.Close()
		t.Fatal("server still accepts connections after stop")
	}
}
