// Package server wires routes and runs the HTTP servers with a graceful stop.
package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"product/internal/auth"
	"product/internal/config"
	"product/internal/httpx"
	"product/internal/web"
)

const (
	maxBody        = 64 << 10
	requestTimeout = 10 * time.Second
)

type Deps struct {
	Config config.Config
	Checks []httpx.Check
	// IPLimit guards the anonymous addresses that do expensive work (password
	// and link checks) per client address. Signed-in calls are limited per user.
	IPLimit *httpx.Limiter
	Pages   *web.Renderer
	// Auth is nil without a database: then there is no sign-in at all.
	Auth *auth.Service
}

// Router serves the pages and the API, the only part the reverse proxy publishes.
func Router(d Deps) http.Handler {
	r := chi.NewRouter()
	mw := []func(http.Handler) http.Handler{httpx.WithRequestID, httpx.Measure}
	if d.Pages != nil {
		// before Recover, so a panic on a page also answers with the error page
		mw = append(mw, httpx.WithErrorPages(d.Pages.ErrorPage))
	}
	mw = append(mw, httpx.Recover, httpx.SecurityHeaders(d.Config.SecureCookies()), httpx.ClientIP(d.Config.TrustedProxies))
	r.Use(mw...)

	r.Get("/healthz", httpx.Healthz)

	switch {
	case d.Auth != nil:
		(&web.Handlers{Pages: d.Pages, Auth: d.Auth, Limit: d.IPLimit}).Register(r)
	case d.Pages != nil:
		r.Handle("/static/*", d.Pages.Static())
	}

	// The product's API goes here. Every open or heavy endpoint goes behind
	// a limiter, checked before any expensive work; signed-in endpoints use
	// d.Auth.Session, d.Auth.CSRF and d.Auth.RequireUser:
	//
	//   r.With(d.Auth.Session, d.Auth.CSRF, d.Auth.RequireUser).Post("/api/items", h.CreateItem)
	r.Route("/api", func(r chi.Router) {
		r.Use(httpx.LimitBody(maxBody), httpx.Deadline(requestTimeout))
	})
	return r
}

// InternalRouter serves what only the host and monitoring may see: readiness
// (it queries the database) and metrics (routes, fault counts). It listens on
// a separate, loopback address.
func InternalRouter(d Deps) http.Handler {
	r := chi.NewRouter()
	r.Use(httpx.WithRequestID, httpx.Recover)
	r.Get("/healthz", httpx.Healthz)
	r.Get("/readyz", httpx.Readyz(d.Checks...))
	r.Handle("/metrics", httpx.MetricsHandler())
	return r
}

// App is one listener and what it serves.
type App struct {
	Addr    string
	Handler http.Handler
}

// Run serves every app until ctx ends, then stops taking new requests and
// waits up to grace for the ones in flight: a deploy must not cut off a
// request that is saving data. If one app fails, the others stop too.
func Run(ctx context.Context, grace time.Duration, apps ...App) error {
	lns := make([]net.Listener, 0, len(apps))
	for _, a := range apps {
		ln, err := net.Listen("tcp", a.Addr)
		if err != nil {
			for _, l := range lns {
				_ = l.Close()
			}
			return fmt.Errorf("server: listen %s: %w", a.Addr, err)
		}
		lns = append(lns, ln)
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	errc := make(chan error, len(apps))
	for i, a := range apps {
		go func(ln net.Listener, h http.Handler) { errc <- Serve(ctx, ln, h, grace) }(lns[i], a.Handler)
	}

	var first error
	for range apps {
		if err := <-errc; err != nil && first == nil {
			first = err
			cancel()
		}
	}
	return first
}

// Serve runs one server on ln until ctx ends, then shuts it down gracefully.
func Serve(ctx context.Context, ln net.Listener, h http.Handler, grace time.Duration) error {
	srv := &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      requestTimeout + 5*time.Second,
		IdleTimeout:       60 * time.Second,
		// Requests in flight keep their context through the shutdown.
		BaseContext: func(net.Listener) context.Context { return context.WithoutCancel(ctx) },
	}

	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()
	slog.Info("server started", "addr", ln.Addr().String())

	select {
	case err := <-errc:
		return fmt.Errorf("server: %w", err)
	case <-ctx.Done():
	}

	slog.Info("server stopping, waiting for requests in flight", "addr", ln.Addr().String(), "grace", grace.String())
	sctx, cancel := context.WithTimeout(context.Background(), grace)
	defer cancel()
	if err := srv.Shutdown(sctx); err != nil {
		return fmt.Errorf("server: shutdown: %w", err)
	}
	if err := <-errc; err != nil && !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("server: %w", err)
	}
	return nil
}
