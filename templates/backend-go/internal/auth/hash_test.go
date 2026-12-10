package auth

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/argon2"
)

func TestDefaultArgon2MatchesTheGuide(t *testing.T) {
	want := Argon2Params{Memory: 64 * 1024, Iterations: 3, Parallelism: 2, SaltLen: 16, KeyLen: 32}
	if DefaultArgon2 != want {
		t.Fatalf("DefaultArgon2 = %+v, want %+v", DefaultArgon2, want)
	}
}

func TestArgon2HashIsRealArgon2id(t *testing.T) {
	const pw = "correct horse battery staple"
	h := NewArgon2(DefaultArgon2)
	enc, err := h.Hash(pw)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(enc, "$argon2id$v=19$m=65536,t=3,p=2$") {
		t.Fatalf("hash = %q, want $argon2id$v=19$m=65536,t=3,p=2$...", enc)
	}

	parts := strings.Split(enc, "$")
	if len(parts) != 6 {
		t.Fatalf("hash has %d parts: %q", len(parts), enc)
	}
	var m, it uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &it, &p); err != nil {
		t.Fatal(err)
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) != 16 {
		t.Fatalf("salt: %d bytes, err %v", len(salt), err)
	}
	key, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(key) != 32 {
		t.Fatalf("key: %d bytes, err %v", len(key), err)
	}
	if !bytes.Equal(key, argon2.IDKey([]byte(pw), salt, it, m, p, 32)) {
		t.Fatal("key is not argon2id of the password with the stated parameters")
	}
	if strings.Contains(enc, pw) {
		t.Fatal("hash contains the password")
	}
}

func TestArgon2Verify(t *testing.T) {
	h := NewArgon2(DefaultArgon2)
	enc, err := h.Hash("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := h.Verify(enc, "correct horse battery staple"); err != nil || !ok {
		t.Fatalf("right password: ok=%v err=%v", ok, err)
	}
	if ok, _ := h.Verify(enc, "correct horse battery stapler"); ok {
		t.Fatal("wrong password verified")
	}
	for _, bad := range []string{"", "plain", "$argon2id$v=19$m=x$y$z", "$bcrypt$whatever"} {
		if ok, _ := h.Verify(bad, "correct horse battery staple"); ok {
			t.Fatalf("malformed hash %q verified", bad)
		}
	}
}

func TestArgon2SaltIsRandom(t *testing.T) {
	h := NewArgon2(DefaultArgon2)
	a, _ := h.Hash("same password here")
	b, _ := h.Hash("same password here")
	if a == b {
		t.Fatal("two hashes of one password are equal: salt is not random")
	}
}

func TestArgon2ReadsParamsFromTheHash(t *testing.T) {
	weak := NewArgon2(Argon2Params{Memory: 8 * 1024, Iterations: 1, Parallelism: 1, SaltLen: 16, KeyLen: 32})
	strong := NewArgon2(DefaultArgon2)

	old, err := weak.Hash("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := strong.Verify(old, "correct horse battery staple"); err != nil || !ok {
		t.Fatalf("hash with older params must still verify: ok=%v err=%v", ok, err)
	}
	if !strong.NeedsRehash(old) {
		t.Fatal("hash below the current params is not marked for rehash")
	}
	cur, _ := strong.Hash("correct horse battery staple")
	if strong.NeedsRehash(cur) {
		t.Fatal("current hash marked for rehash")
	}
}

func TestHashGateRefusesAfterTheWait(t *testing.T) {
	saved := hashGate
	t.Cleanup(func() { hashGate = saved })
	hashGate = newGate(2, 50*time.Millisecond)

	a := NewArgon2(Argon2Params{Memory: 8, Iterations: 1, Parallelism: 1, SaltLen: 16, KeyLen: 16})
	enc, err := a.Hash("long enough password")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := hashGate.enter(); err != nil {
			t.Fatal(err)
		}
	}
	start := time.Now()
	if _, err := a.Hash("long enough password"); !errors.Is(err, ErrBusy) {
		t.Fatalf("Hash with every slot taken: err = %v, want ErrBusy", err)
	}
	if _, err := a.Verify(enc, "long enough password"); !errors.Is(err, ErrBusy) {
		t.Fatalf("Verify with every slot taken: err = %v, want ErrBusy", err)
	}
	if waited := time.Since(start); waited < 90*time.Millisecond {
		t.Fatalf("gave up after %v, before the wait ran out", waited)
	}

	hashGate.leave()
	if ok, err := a.Verify(enc, "long enough password"); err != nil || !ok {
		t.Fatalf("Verify with a free slot: %v %v", ok, err)
	}
	hashGate.leave()
}

func TestHashGateSizeFollowsCPUs(t *testing.T) {
	if got, want := cap(hashGate.slots), max(2, runtime.NumCPU()); got != want {
		t.Fatalf("slots = %d, want %d", got, want)
	}
}
