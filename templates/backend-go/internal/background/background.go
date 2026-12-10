// Package background runs jobs outside requests. A panic in a bare goroutine
// kills the whole process; here it is logged, counted and survived.
package background

import (
	"context"
	"fmt"
	"log/slog"
	"runtime/debug"
	"sync"
	"time"

	"product/internal/httpx"
)

// Group tracks jobs so shutdown can wait for them.
type Group struct {
	wg sync.WaitGroup
}

// Go runs fn once in its own goroutine.
func (g *Group) Go(ctx context.Context, name string, fn func(context.Context) error) {
	g.wg.Add(1)
	go func() {
		defer g.wg.Done()
		runSafe(ctx, name, fn)
	}()
}

// Every runs fn at once and then each interval until ctx ends: a daily job
// with a daily deploy would otherwise never run. A job that must not run
// twice across instances wraps its body in db.Exclusive.
func (g *Group) Every(ctx context.Context, name string, interval time.Duration, fn func(context.Context) error) {
	g.wg.Add(1)
	go func() {
		defer g.wg.Done()
		runSafe(ctx, name, fn)
		t := time.NewTicker(interval)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				runSafe(ctx, name, fn)
			}
		}
	}()
}

// Wait blocks until every job has returned.
func (g *Group) Wait() { g.wg.Wait() }

func runSafe(ctx context.Context, name string, fn func(context.Context) error) {
	defer func() {
		if v := recover(); v != nil {
			httpx.CountFault("job_panic")
			slog.ErrorContext(ctx, "background job panicked", "job", name, "panic", fmt.Sprint(v), "stack", string(debug.Stack()))
		}
	}()
	if err := fn(ctx); err != nil && ctx.Err() == nil {
		httpx.CountFault("job_failed")
		slog.ErrorContext(ctx, "background job failed", "job", name, "err", err)
	}
}
