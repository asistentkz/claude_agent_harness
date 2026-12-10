package httpx

import (
	"context"
	"log/slog"
	"net/http"
	"time"
)

// Check is one dependency the service needs to do its work.
type Check struct {
	Name string
	Run  func(ctx context.Context) error
}

// Healthz says the process is alive. No database: a slow database must not
// get a healthy process restarted.
func Healthz(w http.ResponseWriter, _ *http.Request) {
	JSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// Readyz runs every check and answers an honest 503 when one fails. It is
// served on the internal address only: from outside it would be an
// unlimited way to load the database. The error stays in the log.
func Readyz(checks ...Check) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()

		status, failed := http.StatusOK, map[string]string{}
		for _, c := range checks {
			if err := c.Run(ctx); err != nil {
				status = http.StatusServiceUnavailable
				failed[c.Name] = "unavailable"
				slog.WarnContext(ctx, "readiness check failed", "check", c.Name, "err", err)
			}
		}
		state := "ok"
		if status != http.StatusOK {
			state = "unavailable"
		}
		JSON(w, status, map[string]any{"status": state, "failed": failed})
	}
}
