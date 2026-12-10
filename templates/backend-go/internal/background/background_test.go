package background

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"product/internal/httpx"
)

func TestPanicIsSurvivedAndCounted(t *testing.T) {
	before := httpx.FaultCount("job_panic")
	var g Group

	g.Go(context.Background(), "boom", func(context.Context) error { panic("unexpected answer") })
	g.Wait()

	if httpx.FaultCount("job_panic")-before != 1 {
		t.Fatal("panic not counted")
	}
}

func TestErrorIsCounted(t *testing.T) {
	before := httpx.FaultCount("job_failed")
	var g Group

	g.Go(context.Background(), "fails", func(context.Context) error { return errors.New("x") })
	g.Wait()

	if httpx.FaultCount("job_failed")-before != 1 {
		t.Fatal("error not counted")
	}
}

func TestEveryKeepsRunningAfterPanicAndStopsWithContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	var runs atomic.Int32
	var g Group

	g.Every(ctx, "tick", 5*time.Millisecond, func(context.Context) error {
		if runs.Add(1) == 1 {
			panic("first tick")
		}
		return nil
	})
	deadline := time.Now().Add(2 * time.Second)
	for runs.Load() < 3 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	g.Wait()

	if runs.Load() < 3 {
		t.Fatalf("runs = %d: ticker died after a panic", runs.Load())
	}
}

func TestEveryRunsAtOnce(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	ran := make(chan struct{}, 1)
	var g Group

	g.Every(ctx, "daily", 24*time.Hour, func(context.Context) error {
		ran <- struct{}{}
		return nil
	})
	select {
	case <-ran:
	case <-time.After(2 * time.Second):
		t.Fatal("job waited for the first interval")
	}
	cancel()
	g.Wait()
}
