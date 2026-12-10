// Package db opens the service's own PostgreSQL.
package db

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Open sets the pool size explicitly. Left to the library it is one
// connection per CPU core, and under a burst requests queue up. The pool
// connects lazily: a database that is down shows in /readyz, not as a crash.
func Open(ctx context.Context, url string, maxConns int32) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, errors.New("db: parse DATABASE_URL: " + redact(err.Error(), url))
	}
	cfg.MaxConns = maxConns
	cfg.MinConns = min(4, maxConns)
	cfg.MaxConnIdleTime = 5 * time.Minute
	cfg.HealthCheckPeriod = 30 * time.Second

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, errors.New("db: open pool: " + redact(err.Error(), url))
	}
	return pool, nil
}

var passwordKV = regexp.MustCompile(`(?i)(password\s*=\s*)('[^']*'|\S+)`)

// redact hides the password of url in msg: parse errors quote the
// connection string, and errors end up in logs.
func redact(msg, url string) string {
	if i := strings.Index(url, "://"); i >= 0 {
		rest := url[i+3:]
		if end := strings.IndexAny(rest, "/?"); end >= 0 {
			rest = rest[:end]
		}
		if at := strings.LastIndex(rest, "@"); at >= 0 {
			if c := strings.Index(rest[:at], ":"); c >= 0 && c+1 < at {
				msg = strings.ReplaceAll(msg, rest[c+1:at], "xxxxx")
			}
		}
	}
	return passwordKV.ReplaceAllString(msg, "${1}xxxxx")
}

// Ping is the readiness check.
func Ping(pool *pgxpool.Pool) func(context.Context) error {
	return func(ctx context.Context) error {
		var one int
		return pool.QueryRow(ctx, "SELECT 1").Scan(&one)
	}
}

// Exclusive runs fn only if no other process holds lock; it reports whether
// fn ran. Background jobs use it so a second instance or an overlapping tick
// does not run the same job twice.
func Exclusive(ctx context.Context, pool *pgxpool.Pool, lock int64, fn func(context.Context) error) (bool, error) {
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return false, fmt.Errorf("db: acquire for lock %d: %w", lock, err)
	}
	defer conn.Release()

	var got bool
	if err := conn.QueryRow(ctx, "SELECT pg_try_advisory_lock($1)", lock).Scan(&got); err != nil {
		return false, fmt.Errorf("db: try lock %d: %w", lock, err)
	}
	if !got {
		return false, nil
	}
	defer func() {
		_, _ = conn.Exec(context.WithoutCancel(ctx), "SELECT pg_advisory_unlock($1)", lock)
	}()
	return true, fn(ctx)
}
