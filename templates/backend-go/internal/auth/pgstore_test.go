package auth_test

import (
	"context"
	"os"
	"testing"

	"product/internal/auth"
	"product/internal/auth/authtest"
	"product/internal/db"
)

// Needs a disposable database with migrations applied (server migrate up).
func TestPGStorePassesStoreSuite(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is not set: integration test needs a disposable PostgreSQL database with migrations applied")
	}
	pool, err := db.Open(context.Background(), url, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	authtest.StoreSuite(t, func(*testing.T) auth.Store { return auth.NewPGStore(pool) })
}
