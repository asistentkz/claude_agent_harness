package web_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"product/internal/auth"
	"product/internal/auth/authtest"
	"product/internal/httpx"
	"product/internal/web"
)

const goodPW = "correct horse battery"

type site struct {
	store  *authtest.MemStore
	clock  *authtest.Clock
	hasher *authtest.Hasher
	svc    *auth.Service
	h      http.Handler
}

func newSite(t *testing.T, limit *httpx.Limiter) site {
	t.Helper()
	s := site{store: authtest.NewMemStore(), clock: authtest.NewClock(), hasher: &authtest.Hasher{}}
	svc, err := auth.New(auth.Config{Store: s.store, Hasher: s.hasher, Now: s.clock.Now, Secure: true,
		Secret: []byte("0123456789abcdef0123456789abcdef")})
	if err != nil {
		t.Fatal(err)
	}
	s.svc = svc
	pages, err := web.New(os.DirFS(filepath.Join("..", "..", "web")))
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(httpx.ClientIP([]netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}))
	(&web.Handlers{Pages: pages, Auth: svc, Limit: limit}).Register(r)
	s.h = r
	return s
}

func (s site) user(t *testing.T, login string) {
	t.Helper()
	if _, err := s.svc.CreateUser(context.Background(), login, goodPW, auth.RoleUser); err != nil {
		t.Fatal(err)
	}
}

// browser keeps cookies and comes from ip through the trusted proxy.
type browser struct {
	h       http.Handler
	ip      string
	cookies map[string]*http.Cookie
}

func (s site) browser(ip string) *browser {
	return &browser{h: s.h, ip: ip, cookies: map[string]*http.Cookie{}}
}

func (b *browser) do(method, path string, form url.Values) *httptest.ResponseRecorder {
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	req := httptest.NewRequest(method, path, body)
	req.RemoteAddr = "127.0.0.1:40000"
	req.Header.Set("X-Forwarded-For", b.ip)
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	for _, c := range b.cookies {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	b.h.ServeHTTP(rec, req)
	for _, c := range rec.Result().Cookies() {
		if c.MaxAge < 0 {
			delete(b.cookies, c.Name)
		} else {
			b.cookies[c.Name] = c
		}
	}
	return rec
}

var csrfInput = regexp.MustCompile(`<input[^>]*name="_csrf"[^>]*>`)
var valueAttr = regexp.MustCompile(`value="([^"]*)"`)

func csrfFrom(t *testing.T, body string) string {
	t.Helper()
	m := valueAttr.FindStringSubmatch(csrfInput.FindString(body))
	if m == nil || m[1] == "" {
		t.Fatalf("no _csrf value in page:\n%s", body)
	}
	return m[1]
}

func (b *browser) csrf(t *testing.T, page string) string {
	t.Helper()
	rec := b.do(http.MethodGet, page, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s: status = %d", page, rec.Code)
	}
	return csrfFrom(t, rec.Body.String())
}

func (b *browser) login(t *testing.T, login, pw string) *httptest.ResponseRecorder {
	t.Helper()
	tok := b.csrf(t, "/login")
	return b.do(http.MethodPost, "/login", url.Values{"login": {login}, "password": {pw}, "_csrf": {tok}})
}

func TestLoginPage(t *testing.T) {
	s := newSite(t, nil)
	rec := s.browser("198.51.100.1").do(http.MethodGet, "/login", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `data-qa="screen_login"`) {
		t.Fatalf("GET /login: %d\n%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	csrfFrom(t, rec.Body.String())
}

func TestLoginWithoutCSRFIsForbidden(t *testing.T) {
	s := newSite(t, nil)
	s.user(t, "alice")
	b := s.browser("198.51.100.1")
	b.csrf(t, "/login")
	rec := b.do(http.MethodPost, "/login", url.Values{"login": {"alice"}, "password": {goodPW}})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("POST /login without _csrf: status = %d, want 403", rec.Code)
	}
	if len(s.store.Sessions()) != 0 {
		t.Fatal("session created without CSRF token")
	}
}

func TestLoginSuccess(t *testing.T) {
	s := newSite(t, nil)
	s.user(t, "alice")
	b := s.browser("198.51.100.1")

	rec := b.login(t, "Alice", goodPW)
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/" {
		t.Fatalf("login: %d %q, want 303 to /", rec.Code, rec.Header().Get("Location"))
	}
	c := b.cookies[s.svc.CookieName()]
	if c == nil || !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteLaxMode {
		t.Fatalf("session cookie = %+v", c)
	}

	home := b.do(http.MethodGet, "/", nil)
	if home.Code != http.StatusOK || !strings.Contains(home.Body.String(), `data-qa="screen_home"`) ||
		!strings.Contains(home.Body.String(), "alice") {
		t.Fatalf("home after login: %d\n%s", home.Code, home.Body.String())
	}
}

func TestHomeNeedsSession(t *testing.T) {
	s := newSite(t, nil)
	rec := s.browser("198.51.100.1").do(http.MethodGet, "/", nil)
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/login" {
		t.Fatalf("anonymous /: %d %q, want 303 to /login", rec.Code, rec.Header().Get("Location"))
	}
}

func TestFailedLoginsLookTheSame(t *testing.T) {
	s := newSite(t, nil)
	s.user(t, "alice")
	b := s.browser("198.51.100.1")
	tok := b.csrf(t, "/login")

	wrong := b.do(http.MethodPost, "/login", url.Values{"login": {"alice"}, "password": {"wrong password!!"}, "_csrf": {tok}})
	unknown := b.do(http.MethodPost, "/login", url.Values{"login": {"nobody"}, "password": {"wrong password!!"}, "_csrf": {tok}})

	if wrong.Code != http.StatusUnauthorized || unknown.Code != http.StatusUnauthorized {
		t.Fatalf("codes: wrong password %d, unknown login %d; want 401 both", wrong.Code, unknown.Code)
	}
	if wrong.Body.String() != unknown.Body.String() {
		t.Fatalf("bodies differ:\n--- wrong password\n%s\n--- unknown login\n%s", wrong.Body.String(), unknown.Body.String())
	}
	if strings.Contains(wrong.Body.String(), "alice") || strings.Contains(unknown.Body.String(), "nobody") {
		t.Fatal("failure page echoes the login")
	}
	if _, ok := b.cookies[s.svc.CookieName()]; ok {
		t.Fatal("session cookie set on failure")
	}
}

func TestBlockedLoginAnswersLikeAWrongPassword(t *testing.T) {
	s := newSite(t, nil)
	s.user(t, "alice")
	b := s.browser("198.51.100.1")
	tok := b.csrf(t, "/login")
	post := func(pw string) *httptest.ResponseRecorder {
		return b.do(http.MethodPost, "/login", url.Values{"login": {"alice"}, "password": {pw}, "_csrf": {tok}})
	}
	var wrong *httptest.ResponseRecorder
	for i := 0; i < auth.MaxFailures; i++ {
		wrong = post("wrong password!!")
	}
	blocked := post(goodPW)
	if blocked.Code != http.StatusUnauthorized || blocked.Body.String() != wrong.Body.String() {
		t.Fatalf("blocked: %d, body equal to wrong password: %v", blocked.Code, blocked.Body.String() == wrong.Body.String())
	}
	if blocked.Header().Get("Retry-After") == "" {
		t.Fatal("blocked answer without Retry-After")
	}

	other := s.browser("198.51.100.2")
	if rec := other.login(t, "alice", goodPW); rec.Code != http.StatusSeeOther {
		t.Fatalf("other IP: status = %d, want 303", rec.Code)
	}
}

func TestLoginReplacesTheOldSession(t *testing.T) {
	s := newSite(t, nil)
	s.user(t, "alice")
	b := s.browser("198.51.100.1")
	b.login(t, "alice", goodPW)
	before := b.cookies[s.svc.CookieName()].Value

	b.login(t, "alice", goodPW)
	after := b.cookies[s.svc.CookieName()].Value
	if before == after {
		t.Fatal("session token unchanged after a new login")
	}
	if len(s.store.Sessions()) != 1 {
		t.Fatalf("%d sessions: the old one must be closed on login", len(s.store.Sessions()))
	}
}

func TestLogout(t *testing.T) {
	s := newSite(t, nil)
	s.user(t, "alice")
	b := s.browser("198.51.100.1")
	b.login(t, "alice", goodPW)

	tok := b.csrf(t, "/")
	rec := b.do(http.MethodPost, "/logout", url.Values{"_csrf": {tok}})
	if rec.Code != http.StatusSeeOther {
		t.Fatalf("logout: status = %d, want 303", rec.Code)
	}
	if _, ok := b.cookies[s.svc.CookieName()]; ok {
		t.Fatal("session cookie not cleared")
	}
	if len(s.store.Sessions()) != 0 {
		t.Fatal("session row survived logout")
	}
}

func TestLogoutWithAnotherSessionsTokenIsForbidden(t *testing.T) {
	s := newSite(t, nil)
	s.user(t, "alice")
	s.user(t, "bob")
	alice, bob := s.browser("198.51.100.1"), s.browser("198.51.100.2")
	alice.login(t, "alice", goodPW)
	bob.login(t, "bob", goodPW)

	if rec := alice.do(http.MethodPost, "/logout", url.Values{"_csrf": {bob.csrf(t, "/")}}); rec.Code != http.StatusForbidden {
		t.Fatalf("foreign token: status = %d, want 403", rec.Code)
	}
}

func TestInviteFlow(t *testing.T) {
	s := newSite(t, nil)
	tok, err := s.svc.Invite(context.Background(), "newbie", 0)
	if err != nil {
		t.Fatal(err)
	}
	b := s.browser("198.51.100.1")
	page := b.do(http.MethodGet, "/invite/"+tok, nil)
	if page.Code != http.StatusOK || !strings.Contains(page.Body.String(), `data-qa="screen_set_password"`) {
		t.Fatalf("invite page: %d\n%s", page.Code, page.Body.String())
	}
	if got := page.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("Referrer-Policy = %q: the token in the path must not leak", got)
	}
	if got := page.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q", got)
	}
	csrf := csrfFrom(t, page.Body.String())

	weak := b.do(http.MethodPost, "/invite/"+tok, url.Values{"password": {"short"}, "_csrf": {csrf}})
	if weak.Code < 400 || weak.Code > 499 {
		t.Fatalf("weak password: status = %d, want 4xx", weak.Code)
	}

	done := b.do(http.MethodPost, "/invite/"+tok, url.Values{"password": {goodPW}, "_csrf": {csrf}})
	if done.Code != http.StatusSeeOther || done.Header().Get("Location") != "/login" {
		t.Fatalf("set password: %d %q, want 303 to /login", done.Code, done.Header().Get("Location"))
	}
	if rec := b.login(t, "newbie", goodPW); rec.Code != http.StatusSeeOther {
		t.Fatalf("login after invite: %d", rec.Code)
	}

	again := b.do(http.MethodPost, "/invite/"+tok, url.Values{"password": {"another good password"}, "_csrf": {csrf}})
	unknown := b.do(http.MethodPost, "/invite/never-issued", url.Values{"password": {"another good password"}, "_csrf": {csrf}})
	if again.Code < 400 || again.Code > 499 {
		t.Fatalf("used token: status = %d, want 4xx", again.Code)
	}
	if again.Code != unknown.Code || again.Body.String() != unknown.Body.String() {
		t.Fatal("used and unknown tokens answer differently")
	}
}

func TestInvitePostWithoutCSRFIsForbidden(t *testing.T) {
	s := newSite(t, nil)
	tok, _ := s.svc.Invite(context.Background(), "newbie", 0)
	b := s.browser("198.51.100.1")
	b.do(http.MethodGet, "/invite/"+tok, nil)
	if rec := b.do(http.MethodPost, "/invite/"+tok, url.Values{"password": {goodPW}}); rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", rec.Code)
	}
}

func TestNoSelfRegistration(t *testing.T) {
	s := newSite(t, nil)
	b := s.browser("198.51.100.1")
	for _, path := range []string{"/register", "/signup"} {
		for _, m := range []string{http.MethodGet, http.MethodPost} {
			var form url.Values
			if m == http.MethodPost {
				form = url.Values{"login": {"x"}, "password": {goodPW}}
			}
			rec := b.do(m, path, form)
			if rec.Code != http.StatusNotFound && rec.Code != http.StatusMethodNotAllowed && rec.Code != http.StatusForbidden {
				t.Errorf("%s %s: status = %d, want no such route", m, path, rec.Code)
			}
		}
	}
	if len(s.store.Users()) != 0 {
		t.Fatal("a user appeared without an invitation")
	}
}

func TestLoginIsRateLimited(t *testing.T) {
	s := newSite(t, httpx.NewLimiter(60, 1, httpx.ByIP))
	s.user(t, "alice")
	b := s.browser("198.51.100.1")
	tok := b.csrf(t, "/login")
	post := func() *httptest.ResponseRecorder {
		return b.do(http.MethodPost, "/login", url.Values{"login": {"alice"}, "password": {"wrong password!!"}, "_csrf": {tok}})
	}
	post()
	if rec := post(); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("second POST /login over the limit: status = %d, want 429", rec.Code)
	}
}

func TestBusyHashingAnswers503WithRetryAfter(t *testing.T) {
	s := newSite(t, nil)
	s.user(t, "alice")
	tok, err := s.svc.Invite(context.Background(), "bob", 0)
	if err != nil {
		t.Fatal(err)
	}
	b := s.browser("198.51.100.1")
	loginCSRF := b.csrf(t, "/login")
	inviteCSRF := b.csrf(t, "/invite/"+tok)
	s.hasher.Busy.Store(true)

	for _, rec := range []*httptest.ResponseRecorder{
		b.do(http.MethodPost, "/login", url.Values{"login": {"alice"}, "password": {goodPW}, "_csrf": {loginCSRF}}),
		b.do(http.MethodPost, "/invite/"+tok, url.Values{"password": {"another long passphrase"}, "_csrf": {inviteCSRF}}),
	} {
		if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") == "" {
			t.Fatalf("busy hashing: %d Retry-After %q, want 503 with Retry-After", rec.Code, rec.Header().Get("Retry-After"))
		}
	}
	if len(s.store.Sessions()) != 0 {
		t.Fatal("a session opened while hashing was busy")
	}
}

func TestStaticIsMounted(t *testing.T) {
	s := newSite(t, nil)
	entries, err := os.ReadDir(filepath.Join("..", "..", "web", "static"))
	if err != nil || len(entries) == 0 {
		t.Fatalf("web/static is empty or missing: %v", err)
	}
	var file string
	for _, e := range entries {
		if !e.IsDir() {
			file = e.Name()
			break
		}
	}
	if file == "" {
		t.Fatal("no file directly in web/static")
	}
	if rec := s.browser("198.51.100.1").do(http.MethodGet, "/static/"+file, nil); rec.Code != http.StatusOK {
		t.Fatalf("GET /static/%s: status = %d", file, rec.Code)
	}
}
