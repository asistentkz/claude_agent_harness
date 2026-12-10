// Package httpx holds what every handler needs: answers, faults, middleware,
// health checks and metrics.
package httpx

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
)

// ErrorBody is the one error shape the API answers with.
type ErrorBody struct {
	Error     string `json:"error"`
	Message   string `json:"message,omitempty"`
	RequestID string `json:"request_id,omitempty"`
}

// CodeInternal is what the client sees for any server fault: the cause stays
// in the log, found by request_id.
const CodeInternal = "internal"

// JSON writes v with the given status.
func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Warn("response write failed", "err", err)
	}
}

// ErrorPage renders an HTML error page for status; false means it wrote
// nothing and the caller answers JSON instead.
type ErrorPage func(w http.ResponseWriter, r *http.Request, status int) bool

// WithErrorPages makes Reject and Fault answer a browser with page; API
// clients keep getting JSON (see WantsJSON).
func WithErrorPages(page ErrorPage) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), errorPageKey, page)))
		})
	}
}

// WantsJSON: a path under /api/ or Accept: application/json is an API call;
// anything else is a browser that should see a page.
func WantsJSON(r *http.Request) bool {
	return r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") ||
		strings.Contains(r.Header.Get("Accept"), "application/json")
}

func answer(w http.ResponseWriter, r *http.Request, status int, body ErrorBody) {
	if !WantsJSON(r) {
		if page, ok := r.Context().Value(errorPageKey).(ErrorPage); ok && page(w, r, status) {
			return
		}
	}
	JSON(w, status, body)
}

// Reject answers a client error (4xx) or a refusal (503) in the common shape.
func Reject(w http.ResponseWriter, r *http.Request, status int, code, message string) {
	answer(w, r, status, ErrorBody{Error: code, Message: message, RequestID: RequestID(r.Context())})
}

// routeOf is the route template (/invite/{token}), never the raw path: a
// path may carry a token, and the log must not.
func routeOf(r *http.Request) string {
	if rc := chi.RouteContext(r.Context()); rc != nil && rc.RoutePattern() != "" {
		return rc.RoutePattern()
	}
	return "unmatched"
}

// Fault answers a server fault with an honest 500, so monitoring and the
// client both see a failure. The error goes to the log and the fault
// counter, never to the client: it may carry addresses or credentials.
func Fault(w http.ResponseWriter, r *http.Request, class string, err error) {
	CountFault(class)
	slog.ErrorContext(r.Context(), "fault",
		"class", class,
		"err", err,
		"request_id", RequestID(r.Context()),
		"method", r.Method,
		"route", routeOf(r),
	)
	answer(w, r, http.StatusInternalServerError, ErrorBody{Error: CodeInternal, RequestID: RequestID(r.Context())})
}
