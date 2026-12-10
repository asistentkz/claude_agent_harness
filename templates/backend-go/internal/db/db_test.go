package db

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

// unreachable parses fine; the pool connects lazily, so no server is needed.
const unreachable = "postgres://app:hunter2@127.0.0.1:1/app?connect_timeout=1"

func TestOpenSetsPoolSizeExplicitly(t *testing.T) {
	pool, err := Open(context.Background(), unreachable, 7)
	if err != nil {
		t.Fatalf("Open must not connect eagerly: %v", err)
	}
	defer pool.Close()

	cfg := pool.Config()
	if cfg.MaxConns != 7 {
		t.Fatalf("MaxConns = %d, want 7", cfg.MaxConns)
	}
	if cfg.MinConns > cfg.MaxConns {
		t.Fatalf("MinConns %d > MaxConns %d", cfg.MinConns, cfg.MaxConns)
	}
	if cfg.MaxConnIdleTime == 0 || cfg.HealthCheckPeriod == 0 {
		t.Fatalf("idle time %v, health check %v: set them explicitly", cfg.MaxConnIdleTime, cfg.HealthCheckPeriod)
	}
}

func TestOpenSmallPool(t *testing.T) {
	pool, err := Open(context.Background(), unreachable, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if c := pool.Config(); c.MinConns > 2 {
		t.Fatalf("MinConns = %d for a pool of 2", c.MinConns)
	}
}

func TestOpenBadURLDoesNotLeakPassword(t *testing.T) {
	_, err := Open(context.Background(), "postgres://app:hunter2@127.0.0.1:notaport/app", 2)
	if err == nil {
		t.Fatal("bad url accepted")
	}
	if strings.Contains(err.Error(), "hunter2") {
		t.Fatalf("error prints the password: %v", err)
	}
}

func testURL(t *testing.T) string {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is not set: integration test needs a disposable PostgreSQL database")
	}
	return url
}

func TestPingAgainstRealDatabase(t *testing.T) {
	url := testURL(t)
	ctx := context.Background()
	pool, err := Open(ctx, url, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := Ping(pool)(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestExclusive(t *testing.T) {
	url := testURL(t)
	ctx := context.Background()
	pool, err := Open(ctx, url, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	innerRan := true
	ran, err := Exclusive(ctx, pool, 42, func(ctx context.Context) error {
		innerRan, err = Exclusive(ctx, pool, 42, func(context.Context) error { return nil })
		return err
	})
	if err != nil || !ran {
		t.Fatalf("outer: ran=%v err=%v", ran, err)
	}
	if innerRan {
		t.Fatal("second holder ran while the lock was taken")
	}

	ran, err = Exclusive(ctx, pool, 42, func(context.Context) error { return nil })
	if err != nil || !ran {
		t.Fatalf("lock not released: ran=%v err=%v", ran, err)
	}
}

func TestPingFailsWithoutDatabase(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	pool, err := Open(ctx, unreachable, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := Ping(pool)(ctx); err == nil {
		t.Fatal("ping succeeded with no database listening")
	}
}
