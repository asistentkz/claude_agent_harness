package authtest

import (
	"testing"
	"time"

	"product/internal/auth"
)

func TestMemStorePassesStoreSuite(t *testing.T) {
	StoreSuite(t, func(*testing.T) auth.Store { return NewMemStore() })
}

func TestClockAdvances(t *testing.T) {
	c := NewClock()
	start := c.Now()
	c.Advance(time.Hour)
	if got := c.Now().Sub(start); got != time.Hour {
		t.Fatalf("advanced by %v", got)
	}
}

func TestHasherCounts(t *testing.T) {
	var h Hasher
	enc, _ := h.Hash("long enough password")
	if ok, _ := h.Verify(enc, "long enough password"); !ok {
		t.Fatal("verify failed")
	}
	if ok, _ := h.Verify(enc, "other password!"); ok {
		t.Fatal("wrong password verified")
	}
	if h.Hashes() != 1 || h.Verifies() != 2 {
		t.Fatalf("hashes %d verifies %d", h.Hashes(), h.Verifies())
	}
}
