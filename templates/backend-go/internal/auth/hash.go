package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"time"

	"golang.org/x/crypto/argon2"
)

// Hasher turns passwords into stored hashes and checks them.
type Hasher interface {
	Hash(password string) (string, error)
	Verify(encoded, password string) (bool, error)
	// NeedsRehash reports a hash made with parameters other than the
	// current ones; sign-in replaces it.
	NeedsRehash(encoded string) bool
}

type Argon2Params struct {
	Memory      uint32 // KiB
	Iterations  uint32
	Parallelism uint8
	SaltLen     uint32
	KeyLen      uint32
}

// DefaultArgon2 is the guide's argon2id: 64 MiB, 3 passes, 2 lanes.
var DefaultArgon2 = Argon2Params{Memory: 64 * 1024, Iterations: 3, Parallelism: 2, SaltLen: 16, KeyLen: 32}

// Stored hashes come from our own database, but a corrupted row must not
// make one verification eat all memory.
const (
	maxArgon2Memory     = 1024 * 1024
	maxArgon2Iterations = 64
)

var errMalformedHash = errors.New("auth: malformed password hash")

// gate caps argon2 runs in flight: each takes 64 MiB, so a burst of sign-ins
// must not run them all at once and exhaust memory. A caller that waits
// longer than wait gets ErrBusy.
type gate struct {
	slots chan struct{}
	wait  time.Duration
}

func newGate(n int, wait time.Duration) *gate {
	return &gate{slots: make(chan struct{}, n), wait: wait}
}

func (g *gate) enter() error {
	select {
	case g.slots <- struct{}{}:
		return nil
	default:
	}
	t := time.NewTimer(g.wait)
	defer t.Stop()
	select {
	case g.slots <- struct{}{}:
		return nil
	case <-t.C:
		return ErrBusy
	}
}

func (g *gate) leave() { <-g.slots }

// hashGate is shared by every Argon2: the limit is per process, not per hasher.
var hashGate = newGate(max(2, runtime.NumCPU()), 2*time.Second)

type Argon2 struct{ p Argon2Params }

func NewArgon2(p Argon2Params) *Argon2 { return &Argon2{p: p} }

// Hash returns the PHC string $argon2id$v=19$m=..,t=..,p=..$salt$key, so the
// parameters travel with the hash and can be raised later.
func (a *Argon2) Hash(password string) (string, error) {
	if err := hashGate.enter(); err != nil {
		return "", err
	}
	defer hashGate.leave()
	salt := make([]byte, a.p.SaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("auth: salt: %w", err)
	}
	key := argon2.IDKey([]byte(password), salt, a.p.Iterations, a.p.Memory, a.p.Parallelism, a.p.KeyLen)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version,
		a.p.Memory, a.p.Iterations, a.p.Parallelism,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(key)), nil
}

func (a *Argon2) Verify(encoded, password string) (bool, error) {
	p, salt, key, err := decodeArgon2(encoded)
	if err != nil {
		return false, err
	}
	if err := hashGate.enter(); err != nil {
		return false, err
	}
	defer hashGate.leave()
	got := argon2.IDKey([]byte(password), salt, p.Iterations, p.Memory, p.Parallelism, uint32(len(key))) //nolint:gosec // len(key) is bounded by the decoded hash
	return subtle.ConstantTimeCompare(got, key) == 1, nil
}

func (a *Argon2) NeedsRehash(encoded string) bool {
	p, salt, key, err := decodeArgon2(encoded)
	if err != nil {
		return true
	}
	p.SaltLen, p.KeyLen = uint32(len(salt)), uint32(len(key)) //nolint:gosec // lengths of decoded hash parts
	return p != a.p
}

func decodeArgon2(encoded string) (Argon2Params, []byte, []byte, error) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" {
		return Argon2Params{}, nil, nil, errMalformedHash
	}
	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return Argon2Params{}, nil, nil, errMalformedHash
	}
	var p Argon2Params
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &p.Memory, &p.Iterations, &p.Parallelism); err != nil ||
		p.Memory == 0 || p.Memory > maxArgon2Memory || p.Iterations == 0 || p.Iterations > maxArgon2Iterations || p.Parallelism == 0 {
		return Argon2Params{}, nil, nil, errMalformedHash
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) == 0 {
		return Argon2Params{}, nil, nil, errMalformedHash
	}
	key, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(key) < 16 || len(key) > 1024 {
		return Argon2Params{}, nil, nil, errMalformedHash
	}
	return p, salt, key, nil
}
