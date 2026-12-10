package web_test

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"product/internal/auth"
	"product/internal/web"
)

// Layout convention: templates/layout.html defines "layout" and calls
// "title" and "content"; every templates/pages/<name>.html defines both.
const layout = `{{define "layout"}}<!doctype html><html><head><title>{{template "title" .}}</title></head><body>{{template "content" .}}</body></html>{{end}}`

func fakeFS() fstest.MapFS {
	return fstest.MapFS{
		"templates/layout.html":       {Data: []byte(layout)},
		"templates/pages/hello.html":  {Data: []byte(`{{define "title"}}Hello{{end}}{{define "content"}}<main data-qa="screen_hello"><p>{{.Error}}</p>{{with .User}}<b>{{.Login}}</b>{{end}}</main>{{end}}`)},
		"templates/pages/other.html":  {Data: []byte(`{{define "title"}}Other{{end}}{{define "content"}}<main data-qa="screen_other">other</main>{{end}}`)},
		"templates/pages/broken.html": {Data: []byte(`{{define "title"}}Broken{{end}}{{define "content"}}<main data-qa="screen_broken">{{.Data.Missing}}</main>{{end}}`)},
		"static/app.css":              {Data: []byte("body{margin:0}")},
	}
}

func TestRenderEscapesByDefault(t *testing.T) {
	r, err := web.New(fakeFS())
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	err = r.Render(rec, http.StatusOK, "hello", web.View{
		Error: `<img src=x onerror=alert(1)>`,
		User:  &auth.User{Login: `<script>alert(1)</script>`},
	})
	if err != nil {
		t.Fatal(err)
	}
	body := rec.Body.String()
	if strings.Contains(body, "<script>alert(1)</script>") || strings.Contains(body, "<img src=x") {
		t.Fatalf("user text rendered raw:\n%s", body)
	}
	if !strings.Contains(body, "&lt;script&gt;alert(1)&lt;/script&gt;") {
		t.Fatalf("escaped login missing:\n%s", body)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/html; charset=utf-8" {
		t.Fatalf("Content-Type = %q", ct)
	}
}

func TestPagesAreIsolated(t *testing.T) {
	r, err := web.New(fakeFS())
	if err != nil {
		t.Fatal(err)
	}
	if got := r.Pages(); !slices.Equal(got, []string{"broken", "hello", "other"}) {
		t.Fatalf("Pages = %v", got)
	}
	rec := httptest.NewRecorder()
	if err := r.Render(rec, http.StatusCreated, "other", web.View{}); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusCreated || !strings.Contains(rec.Body.String(), `data-qa="screen_other"`) ||
		strings.Contains(rec.Body.String(), "screen_hello") {
		t.Fatalf("%d\n%s", rec.Code, rec.Body.String())
	}
}

func TestRenderFailureWritesNothing(t *testing.T) {
	r, err := web.New(fakeFS())
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	if err := r.Render(rec, http.StatusOK, "broken", web.View{Data: 42}); err == nil {
		t.Fatal("template error not reported")
	}
	if rec.Body.Len() != 0 {
		t.Fatalf("half a page was sent: %q", rec.Body.String())
	}

	if err := r.Render(httptest.NewRecorder(), http.StatusOK, "nope", web.View{}); err == nil {
		t.Fatal("unknown page rendered")
	}
}

func TestNewRejectsBrokenTemplates(t *testing.T) {
	fsys := fakeFS()
	fsys["templates/pages/bad.html"] = &fstest.MapFile{Data: []byte(`{{define "content"}}{{end`)}
	if _, err := web.New(fsys); err == nil {
		t.Fatal("syntax error accepted at start")
	}
}

func TestStatic(t *testing.T) {
	r, err := web.New(fakeFS())
	if err != nil {
		t.Fatal(err)
	}
	h := r.Static()
	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	if rec := get("/static/app.css"); rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/css") ||
		rec.Body.String() != "body{margin:0}" {
		t.Fatalf("app.css: %d %q %q", rec.Code, rec.Header().Get("Content-Type"), rec.Body.String())
	}
	if rec := get("/static/"); rec.Code != http.StatusNotFound {
		t.Fatalf("directory listing: status = %d, want 404", rec.Code)
	}
	if rec := get("/static/../templates/layout.html"); rec.Code == http.StatusOK && strings.Contains(rec.Body.String(), "define") {
		t.Fatal("templates are served as static files")
	}
}

// The real templates shipped with the skeleton.

func realFS(t *testing.T) *web.Renderer {
	t.Helper()
	dir := filepath.Join("..", "..", "web")
	if _, err := os.Stat(filepath.Join(dir, "templates")); err != nil {
		t.Fatalf("web/templates missing: %v", err)
	}
	r, err := web.New(os.DirFS(dir))
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func renderReal(t *testing.T, r *web.Renderer, page string, v web.View) string {
	t.Helper()
	rec := httptest.NewRecorder()
	if err := r.Render(rec, http.StatusOK, page, v); err != nil {
		t.Fatalf("%s: %v", page, err)
	}
	return rec.Body.String()
}

var sample = web.View{CSRF: "csrf-sample", User: &auth.User{Login: "alice", Role: auth.RoleUser}, Form: map[string]string{}}

func TestRealPagesExist(t *testing.T) {
	got := realFS(t).Pages()
	for _, want := range []string{"home", "login", "set_password"} {
		if !slices.Contains(got, want) {
			t.Errorf("page %q missing; have %v", want, got)
		}
	}
}

func TestEveryRealPageHasScreenMarker(t *testing.T) {
	r := realFS(t)
	for _, p := range r.Pages() {
		if body := renderReal(t, r, p, sample); !strings.Contains(body, `data-qa="screen_`+p+`"`) {
			t.Errorf("page %s has no data-qa=\"screen_%s\"", p, p)
		}
	}
}

var (
	interactive = regexp.MustCompile(`(?is)<(button|a|input|select|textarea)\b[^>]*>`)
	hidden      = regexp.MustCompile(`(?i)type="hidden"`)
	anchorHref  = regexp.MustCompile(`(?i)^<a\b`)
)

func TestEveryInteractiveElementHasDataQA(t *testing.T) {
	r := realFS(t)
	for _, p := range r.Pages() {
		for _, tag := range interactive.FindAllString(renderReal(t, r, p, sample), -1) {
			if hidden.MatchString(tag) || (anchorHref.MatchString(tag) && !strings.Contains(tag, "href")) {
				continue
			}
			if !strings.Contains(tag, "data-qa=") {
				t.Errorf("page %s: %s has no data-qa", p, tag)
			}
		}
	}
}

func TestLoginPageFields(t *testing.T) {
	body := renderReal(t, realFS(t), "login", sample)
	for _, qa := range []string{"login_username", "login_password", "login_submit"} {
		if !strings.Contains(body, `data-qa="`+qa+`"`) {
			t.Errorf("login page has no data-qa=%q", qa)
		}
	}
	for _, field := range []string{`name="login"`, `name="password"`, `name="_csrf"`, `value="csrf-sample"`} {
		if !strings.Contains(body, field) {
			t.Errorf("login page has no %s", field)
		}
	}
	if !regexp.MustCompile(`(?i)<form[^>]*method="post"`).MatchString(body) {
		t.Error("login form is not POST")
	}
}

func TestSetPasswordPageFields(t *testing.T) {
	body := renderReal(t, realFS(t), "set_password", sample)
	for _, field := range []string{`name="password"`, `name="_csrf"`, `value="csrf-sample"`} {
		if !strings.Contains(body, field) {
			t.Errorf("set_password page has no %s", field)
		}
	}
}

func TestRealHomeEscapesLogin(t *testing.T) {
	v := sample
	v.User = &auth.User{Login: `<script>alert(1)</script>`}
	body := renderReal(t, realFS(t), "home", v)
	if strings.Contains(body, "<script>alert(1)") {
		t.Fatal("login rendered raw on the home page")
	}
	if !strings.Contains(body, "&lt;script&gt;alert(1)&lt;/script&gt;") {
		t.Fatal("home page does not show the signed-in login")
	}
}
