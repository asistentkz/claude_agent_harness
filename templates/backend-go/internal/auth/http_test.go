package auth_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"product/internal/auth"
	"product/internal/auth/authtest"
)

func cookieNamed(cs []*http.Cookie, name string) *http.Cookie {
	for _, c := range cs {
		if c.Name == name {
			return c
		}
	}
	return nil
}

func TestSessionCookieFlags(t *testing.T) {
	for _, tc := range []struct {
		secure bool
		name   string
	}{{true, "__Host-sid"}, {false, "sid"}} {
		svc, err := auth.New(auth.Config{Store: authtest.NewMemStore(), Hasher: &authtest.Hasher{}, Secret: secret, Secure: tc.secure})
		if err != nil {
			t.Fatal(err)
		}
		if svc.CookieName() != tc.name {
			t.Fatalf("secure=%v: CookieName = %q, want %q", tc.secure, svc.CookieName(), tc.name)
		}
		rec := httptest.NewRecorder()
		svc.SetSessionCookie(rec, "tok")
		c := cookieNamed(rec.Result().Cookies(), tc.name)
		if c == nil {
			t.Fatalf("secure=%v: no %s cookie", tc.secure, tc.name)
		}
		if !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Path != "/" || c.Domain != "" || c.Value != "tok" {
			t.Fatalf("secure=%v: cookie = %+v", tc.secure, c)
		}
		if c.Secure != tc.secure {
			t.Fatalf("secure=%v: cookie Secure = %v", tc.secure, c.Secure)
		}

		rec = httptest.NewRecorder()
		svc.ClearSessionCookie(rec)
		c = cookieNamed(rec.Result().Cookies(), tc.name)
		if c == nil || c.MaxAge >= 0 || c.Value != "" {
			t.Fatalf("secure=%v: clearing cookie = %+v", tc.secure, c)
		}
	}
}

// client carries cookies between calls to one handler.
type client struct {
	h       http.Handler
	cookies map[string]*http.Cookie
}

func newClient(h http.Handler) *client { return &client{h: h, cookies: map[string]*http.Cookie{}} }

func (c *client) do(method, path string, form url.Values, header http.Header) *httptest.ResponseRecorder {
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	req := httptest.NewRequest(method, path, body)
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	for k, vs := range header {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	for _, ck := range c.cookies {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	for _, ck := range rec.Result().Cookies() {
		if ck.MaxAge < 0 {
			delete(c.cookies, ck.Name)
		} else {
			c.cookies[ck.Name] = ck
		}
	}
	return rec
}

// app: GET /token answers the CSRF token for the caller, POST /act is a
// protected action, /me needs a user, /admin needs an admin.
func app(svc *auth.Service) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, svc.CSRFToken(w, r))
	})
	mux.HandleFunc("/act", func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "done") })
	mux.Handle("/me", svc.RequireUser(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cur, ok := auth.FromContext(r.Context())
		if !ok {
			http.Error(w, "no user in context", http.StatusInternalServerError)
			return
		}
		_, _ = io.WriteString(w, cur.User.Login)
	})))
	mux.Handle("/api/me", svc.RequireUser(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "api")
	})))
	mux.Handle("/admin", svc.RequireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "admin")
	})))
	return svc.Session(svc.CSRF(mux))
}

func signedIn(t *testing.T, e env, login string, role auth.Role) *client {
	t.Helper()
	e.user(t, login, role)
	tok, err := e.login(login, goodPW, ip1)
	if err != nil {
		t.Fatal(err)
	}
	c := newClient(app(e.svc))
	c.cookies[e.svc.CookieName()] = &http.Cookie{Name: e.svc.CookieName(), Value: tok}
	return c
}

func TestCSRFRequiredOnUnsafeMethods(t *testing.T) {
	e := newEnv(t)
	c := signedIn(t, e, "alice", auth.RoleUser)

	for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		if rec := c.do(m, "/act", url.Values{}, nil); rec.Code != http.StatusForbidden {
			t.Errorf("%s without token: status = %d, want 403", m, rec.Code)
		}
	}
	for _, m := range []string{http.MethodGet, http.MethodHead, http.MethodOptions} {
		if rec := c.do(m, "/act", nil, nil); rec.Code != http.StatusOK {
			t.Errorf("%s: status = %d, want 200 without token", m, rec.Code)
		}
	}

	tok := c.do(http.MethodGet, "/token", nil, nil).Body.String()
	if tok == "" {
		t.Fatal("no CSRF token for a signed-in user")
	}
	if rec := c.do(http.MethodPost, "/act", url.Values{auth.CSRFField: {tok}}, nil); rec.Code != http.StatusOK {
		t.Fatalf("form token: status = %d", rec.Code)
	}
	if rec := c.do(http.MethodPost, "/act", url.Values{}, http.Header{auth.CSRFHeader: {tok}}); rec.Code != http.StatusOK {
		t.Fatalf("header token: status = %d", rec.Code)
	}
	rec := c.do(http.MethodPost, "/act", url.Values{auth.CSRFField: {tok + "x"}}, nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("wrong token: status = %d, want 403", rec.Code)
	}
	if strings.Contains(rec.Body.String(), tok) {
		t.Fatal("403 body reveals the expected token")
	}
}

func TestCSRFTokenIsBoundToTheSession(t *testing.T) {
	e := newEnv(t)
	alice := signedIn(t, e, "alice", auth.RoleUser)
	bob := signedIn(t, e, "bob", auth.RoleUser)

	bobs := bob.do(http.MethodGet, "/token", nil, nil).Body.String()
	if rec := alice.do(http.MethodPost, "/act", url.Values{auth.CSRFField: {bobs}}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("another session's token: status = %d, want 403", rec.Code)
	}
}

func TestPreSessionCSRF(t *testing.T) {
	e := newEnv(t)
	c := newClient(app(e.svc))

	if rec := c.do(http.MethodPost, "/act", url.Values{}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("anonymous POST without token: status = %d, want 403", rec.Code)
	}

	tok := c.do(http.MethodGet, "/token", nil, nil).Body.String()
	if tok == "" || len(c.cookies) == 0 {
		t.Fatal("anonymous visitor got no pre-session token and cookie")
	}
	for _, ck := range c.cookies {
		if !ck.HttpOnly || ck.SameSite != http.SameSiteLaxMode {
			t.Fatalf("pre-session cookie = %+v", ck)
		}
	}
	if again := c.do(http.MethodGet, "/token", nil, nil).Body.String(); again != tok {
		t.Fatal("pre-session token changes between pages: two open forms would break each other")
	}
	if rec := c.do(http.MethodPost, "/act", url.Values{auth.CSRFField: {tok}}, nil); rec.Code != http.StatusOK {
		t.Fatalf("anonymous POST with token: status = %d", rec.Code)
	}
	if rec := c.do(http.MethodPost, "/act", url.Values{auth.CSRFField: {"forged"}}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("anonymous POST with wrong token: status = %d", rec.Code)
	}
}

func TestPreSessionCookieIsSigned(t *testing.T) {
	e := newEnv(t)
	c := newClient(app(e.svc))
	tok := c.do(http.MethodGet, "/token", nil, nil).Body.String()
	for _, ck := range c.cookies {
		v := []byte(ck.Value)
		v[len(v)-1] ^= 1
		ck.Value = string(v)
	}
	if rec := c.do(http.MethodPost, "/act", url.Values{auth.CSRFField: {tok}}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("tampered pre-session cookie: status = %d, want 403", rec.Code)
	}

	other, err := auth.New(auth.Config{Store: authtest.NewMemStore(), Hasher: &authtest.Hasher{}, Now: e.clock.Now,
		Secret: []byte("another-secret-another-secret-32"), Secure: true})
	if err != nil {
		t.Fatal(err)
	}
	foreign := newClient(app(other))
	ftok := foreign.do(http.MethodGet, "/token", nil, nil).Body.String()
	c.cookies = foreign.cookies
	if rec := c.do(http.MethodPost, "/act", url.Values{auth.CSRFField: {ftok}}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("cookie signed with another secret: status = %d, want 403", rec.Code)
	}
}

func TestPreSessionTokenExpiresAfterAnHour(t *testing.T) {
	e := newEnv(t)
	c := newClient(app(e.svc))
	tok := c.do(http.MethodGet, "/token", nil, nil).Body.String()
	e.clock.Advance(time.Hour + time.Minute)
	if rec := c.do(http.MethodPost, "/act", url.Values{auth.CSRFField: {tok}}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("pre-session token older than an hour: status = %d, want 403", rec.Code)
	}
}

func TestSessionMiddlewareDropsDeadCookie(t *testing.T) {
	e := newEnv(t)
	c := newClient(app(e.svc))
	c.cookies[e.svc.CookieName()] = &http.Cookie{Name: e.svc.CookieName(), Value: "stale"}
	rec := c.do(http.MethodGet, "/me", nil, nil)
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/login" {
		t.Fatalf("stale cookie: %d %q, want 303 to /login", rec.Code, rec.Header().Get("Location"))
	}
	if _, ok := c.cookies[e.svc.CookieName()]; ok {
		t.Fatal("stale session cookie was not cleared")
	}
}

func TestRequireUserAndAdmin(t *testing.T) {
	e := newEnv(t)
	anon := newClient(app(e.svc))
	if rec := anon.do(http.MethodGet, "/me", nil, nil); rec.Code != http.StatusSeeOther {
		t.Fatalf("anonymous /me: status = %d, want 303", rec.Code)
	}

	user := signedIn(t, e, "alice", auth.RoleUser)
	if rec := user.do(http.MethodGet, "/me", nil, nil); rec.Code != http.StatusOK || rec.Body.String() != "alice" {
		t.Fatalf("user /me: %d %q", rec.Code, rec.Body.String())
	}
	if rec := user.do(http.MethodGet, "/admin", nil, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("user /admin: status = %d, want 403", rec.Code)
	}

	admin := signedIn(t, e, "boss", auth.RoleAdmin)
	if rec := admin.do(http.MethodGet, "/admin", nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("admin /admin: status = %d", rec.Code)
	}
}

func TestRequireUserAnswersAPIWith401JSON(t *testing.T) {
	e := newEnv(t)
	anon := newClient(app(e.svc))
	for _, tc := range []struct {
		path   string
		header http.Header
	}{
		{"/api/me", nil},
		{"/me", http.Header{"Accept": {"application/json"}}},
	} {
		rec := anon.do(http.MethodGet, tc.path, nil, tc.header)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("anonymous %s: status = %d, want 401", tc.path, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") || !strings.Contains(rec.Body.String(), `"unauthorized"`) {
			t.Fatalf("anonymous %s: %q %s", tc.path, ct, rec.Body.String())
		}
	}
	if rec := anon.do(http.MethodGet, "/me", nil, http.Header{"Accept": {"text/html"}}); rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/login" {
		t.Fatalf("anonymous browser /me: %d %q, want 303 to /login", rec.Code, rec.Header().Get("Location"))
	}
}

func TestFromContextWithoutSession(t *testing.T) {
	if _, ok := auth.FromContext(context.Background()); ok {
		t.Fatal("FromContext reports a user on an empty context")
	}
}
