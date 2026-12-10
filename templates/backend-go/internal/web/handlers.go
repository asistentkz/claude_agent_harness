package web

import (
	"errors"
	"log/slog"
	"math"
	"net"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"product/internal/auth"
	"product/internal/httpx"
)

// A sign-in form is a few hundred bytes; anything bigger is not one.
const maxFormBody = 16 << 10

const (
	msgSignInFailed = "Неверный логин или пароль"
	msgBadLink      = "Ссылка недействительна или устарела. Попросите администратора выдать новую."
	msgRulesNotMet  = "Пароль не подходит: от 12 до 128 символов, не из списка частых и не совпадает с логином."
)

// Handlers are the sign-in pages. There is no sign-up: accounts come only
// from an admin's invitation (guides/auth.md).
type Handlers struct {
	Pages *Renderer
	Auth  *auth.Service
	// Limit guards the POSTs that check a password or a link, per client
	// address; nil means no limit (tests).
	Limit *httpx.Limiter
}

func (h *Handlers) Register(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(httpx.LimitBody(maxFormBody), private)
		limited := r.With(h.limit, h.Auth.Session, h.Auth.CSRF)
		open := r.With(h.Auth.Session, h.Auth.CSRF)

		open.Get("/login", h.loginPage)
		limited.Post("/login", h.login)
		open.Post("/logout", h.logout)
		open.Get("/invite/{token}", h.invitePage)
		limited.Post("/invite/{token}", h.setPassword)
		open.With(h.Auth.RequireUser).Get("/", h.home)
	})
	r.Handle("/static/*", h.Pages.Static())
}

func (h *Handlers) limit(next http.Handler) http.Handler {
	if h.Limit == nil {
		return next
	}
	return h.Limit.Middleware(next)
}

// private: pages with sessions, CSRF tokens or a token in the path must not
// be cached or leak the address through Referer.
func private(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

func (h *Handlers) render(w http.ResponseWriter, r *http.Request, status int, page string, v View) {
	if err := h.Pages.Render(w, status, page, v); err != nil {
		httpx.Fault(w, r, "render", err)
	}
}

// busy answers 503 when password hashing has no free slot: a retry soon will
// likely pass, so it is a refusal with Retry-After, not a fault.
func busy(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Retry-After", "5")
	httpx.Reject(w, r, http.StatusServiceUnavailable, "busy", "")
}

func (h *Handlers) loginPage(w http.ResponseWriter, r *http.Request) {
	h.render(w, r, http.StatusOK, "login", View{CSRF: h.Auth.CSRFToken(w, r)})
}

// login answers every refusal with the same page and code; a block only
// adds Retry-After. The login is not echoed back.
func (h *Handlers) login(w http.ResponseWriter, r *http.Request) {
	tok, err := h.Auth.Login(r.Context(), r.PostFormValue("login"), r.PostFormValue("password"), clientIP(r), r.UserAgent())
	if errors.Is(err, auth.ErrInvalidCredentials) {
		var blocked *auth.BlockedError
		if errors.As(err, &blocked) {
			w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(blocked.RetryAfter.Seconds()))))
		}
		h.render(w, r, http.StatusUnauthorized, "login", View{CSRF: h.Auth.CSRFToken(w, r), Error: msgSignInFailed})
		return
	}
	if errors.Is(err, auth.ErrBusy) {
		busy(w, r)
		return
	}
	if err != nil {
		httpx.Fault(w, r, "login", err)
		return
	}
	// A new session every time; the one the browser had is closed, so a
	// planted session id is worthless after sign-in.
	if old, err := r.Cookie(h.Auth.CookieName()); err == nil {
		if err := h.Auth.Logout(r.Context(), old.Value); err != nil {
			slog.WarnContext(r.Context(), "old session not closed", "err", err)
		}
	}
	h.Auth.SetSessionCookie(w, tok)
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (h *Handlers) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(h.Auth.CookieName()); err == nil {
		if err := h.Auth.Logout(r.Context(), c.Value); err != nil {
			httpx.Fault(w, r, "logout", err)
			return
		}
	}
	h.Auth.ClearSessionCookie(w)
	http.Redirect(w, r, "/login", http.StatusSeeOther)
}

func (h *Handlers) invitePage(w http.ResponseWriter, r *http.Request) {
	h.render(w, r, http.StatusOK, "set_password", View{CSRF: h.Auth.CSRFToken(w, r)})
}

// setPassword serves invite and reset links alike. Unknown, used and
// expired links get one answer.
func (h *Handlers) setPassword(w http.ResponseWriter, r *http.Request) {
	err := h.Auth.SetPasswordWithToken(r.Context(), chi.URLParam(r, "token"), r.PostFormValue("password"))
	switch {
	case err == nil:
		http.Redirect(w, r, "/login", http.StatusSeeOther)
	case errors.Is(err, auth.ErrWeakPassword):
		h.render(w, r, http.StatusUnprocessableEntity, "set_password", View{CSRF: h.Auth.CSRFToken(w, r), Error: msgRulesNotMet})
	case errors.Is(err, auth.ErrInvalidToken):
		h.render(w, r, http.StatusBadRequest, "set_password", View{CSRF: h.Auth.CSRFToken(w, r), Error: msgBadLink})
	case errors.Is(err, auth.ErrBusy):
		busy(w, r)
	default:
		httpx.Fault(w, r, "set_password", err)
	}
}

func (h *Handlers) home(w http.ResponseWriter, r *http.Request) {
	cur, _ := auth.FromContext(r.Context())
	h.render(w, r, http.StatusOK, "home", View{User: &cur.User, CSRF: cur.Session.CSRFToken})
}

// clientIP prefers the address resolved by httpx.ClientIP.
func clientIP(r *http.Request) string {
	if ip := httpx.ClientAddr(r.Context()); ip.IsValid() {
		return ip.String()
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}
