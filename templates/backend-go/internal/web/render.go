// Package web renders server-side pages with html/template and serves the
// static files. Every page is its own template set on top of the layout, so
// one page's "content" never leaks into another.
package web

import (
	"bytes"
	"errors"
	"fmt"
	"html/template"
	"io/fs"
	"net/http"
	"path"
	"sort"
	"strings"

	"product/internal/auth"
	"product/internal/httpx"
)

// View is what every page gets. html/template escapes all of it by context.
type View struct {
	User  *auth.User
	CSRF  string
	Error string
	Form  map[string]string
	Data  any
}

type Renderer struct {
	pages  map[string]*template.Template
	static fs.FS
}

// New parses templates/layout.html, the optional templates/partials/*.html
// and every templates/pages/<name>.html. A broken template stops the start
// instead of failing on the first visit.
func New(fsys fs.FS) (*Renderer, error) {
	base, err := template.ParseFS(fsys, "templates/layout.html")
	if err != nil {
		return nil, fmt.Errorf("web: layout: %w", err)
	}
	if partials, _ := fs.Glob(fsys, "templates/partials/*.html"); len(partials) > 0 {
		if base, err = base.ParseFS(fsys, partials...); err != nil {
			return nil, fmt.Errorf("web: partials: %w", err)
		}
	}
	files, err := fs.Glob(fsys, "templates/pages/*.html")
	if err != nil {
		return nil, fmt.Errorf("web: pages: %w", err)
	}
	if len(files) == 0 {
		return nil, errors.New("web: no templates/pages/*.html")
	}
	r := &Renderer{pages: map[string]*template.Template{}}
	for _, f := range files {
		t, err := base.Clone()
		if err != nil {
			return nil, fmt.Errorf("web: %s: %w", f, err)
		}
		if t, err = t.ParseFS(fsys, f); err != nil {
			return nil, fmt.Errorf("web: %s: %w", f, err)
		}
		r.pages[strings.TrimSuffix(path.Base(f), ".html")] = t
	}
	if r.static, err = fs.Sub(fsys, "static"); err != nil {
		return nil, fmt.Errorf("web: static: %w", err)
	}
	return r, nil
}

// Pages lists the page names, sorted.
func (r *Renderer) Pages() []string {
	names := make([]string, 0, len(r.pages))
	for n := range r.pages {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

// Render executes into a buffer first: a template error mid-page must not
// send half a page with a 200.
func (r *Renderer) Render(w http.ResponseWriter, status int, page string, v View) error {
	t, ok := r.pages[page]
	if !ok {
		return fmt.Errorf("web: no page %q", page)
	}
	var buf bytes.Buffer
	if err := t.ExecuteTemplate(&buf, "layout", v); err != nil {
		return fmt.Errorf("web: render %s: %w", page, err)
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_, err := buf.WriteTo(w)
	return err
}

// ErrorView is what the error page shows: a title and a message for a
// person, and the request id to quote when asking for help.
type ErrorView struct {
	Status    int
	Title     string
	Message   string
	RequestID string
}

var errorTexts = map[int][2]string{
	http.StatusForbidden:             {"Нет доступа", "Действие не разрешено. Обновите страницу и попробуйте ещё раз."},
	http.StatusNotFound:              {"Страница не найдена", "Такой страницы нет. Проверьте адрес."},
	http.StatusRequestEntityTooLarge: {"Слишком большой запрос", "Отправленные данные слишком велики."},
	http.StatusTooManyRequests:       {"Слишком много попыток", "Подождите немного и попробуйте снова."},
	http.StatusServiceUnavailable:    {"Сервис занят", "Сейчас слишком много запросов. Попробуйте через минуту."},
}

// ErrorPage renders pages/error.html for status (httpx.ErrorPage); false
// means nothing was written and the caller answers JSON.
func (r *Renderer) ErrorPage(w http.ResponseWriter, req *http.Request, status int) bool {
	text, ok := errorTexts[status]
	if !ok {
		text = [2]string{"Что-то пошло не так", "Ошибка на нашей стороне. Попробуйте позже."}
		if status < http.StatusInternalServerError {
			text = [2]string{"Запрос не выполнен", "Проверьте данные и попробуйте ещё раз."}
		}
	}
	v := View{Data: ErrorView{Status: status, Title: text[0], Message: text[1], RequestID: httpx.RequestID(req.Context())}}
	return r.Render(w, status, "error", v) == nil
}

// Static serves /static/<file> from static/. No directory listings, and
// nothing outside static/: templates are not files to download.
func (r *Renderer) Static() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		name := strings.TrimPrefix(req.URL.Path, "/static/")
		if name == "" || !fs.ValidPath(name) {
			http.NotFound(w, req)
			return
		}
		fi, err := fs.Stat(r.static, name)
		if err != nil || fi.IsDir() {
			http.NotFound(w, req)
			return
		}
		http.ServeFileFS(w, req, r.static, name) //nolint:gosec // name passed fs.ValidPath and r.static is static/ only
	})
}
