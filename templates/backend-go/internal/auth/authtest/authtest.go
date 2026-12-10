// Package authtest holds test doubles for auth: an in-memory Store, the Store
// contract suite every implementation must pass, a fake clock and a counting
// hasher. Test code only; never wired into the server.
package authtest

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"product/internal/auth"
)

// Clock is a settable time source for auth.Config.Now.
type Clock struct {
	mu sync.Mutex
	t  time.Time
}

func NewClock() *Clock {
	return &Clock{t: time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)}
}

func (c *Clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *Clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

// Hasher is a fast auth.Hasher that counts calls, so tests can prove both
// login branches pay for a verification. Busy makes it answer auth.ErrBusy.
type Hasher struct {
	Rehash   atomic.Bool
	Busy     atomic.Bool
	hashes   atomic.Int64
	verifies atomic.Int64
}

func (h *Hasher) Hash(password string) (string, error) {
	if h.Busy.Load() {
		return "", auth.ErrBusy
	}
	h.hashes.Add(1)
	sum := sha256.Sum256([]byte(password))
	return "fake$" + hex.EncodeToString(sum[:]), nil
}

func (h *Hasher) Verify(encoded, password string) (bool, error) {
	if h.Busy.Load() {
		return false, auth.ErrBusy
	}
	h.verifies.Add(1)
	sum := sha256.Sum256([]byte(password))
	return encoded == "fake$"+hex.EncodeToString(sum[:]), nil
}

func (h *Hasher) NeedsRehash(string) bool { return h.Rehash.Load() }

func (h *Hasher) Hashes() int64   { return h.hashes.Load() }
func (h *Hasher) Verifies() int64 { return h.verifies.Load() }

// MemStore is an in-memory auth.Store.
type MemStore struct {
	mu       sync.Mutex
	nextID   int64
	users    map[int64]auth.User
	sessions map[string]auth.Session
	attempts map[[2]string]auth.Attempt
	tokens   map[int64]auth.Token
}

var _ auth.Store = (*MemStore)(nil)

func NewMemStore() *MemStore {
	return &MemStore{
		users:    map[int64]auth.User{},
		sessions: map[string]auth.Session{},
		attempts: map[[2]string]auth.Attempt{},
		tokens:   map[int64]auth.Token{},
	}
}

func (m *MemStore) id() int64 { m.nextID++; return m.nextID }

func (m *MemStore) CreateUser(_ context.Context, u auth.User) (auth.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, x := range m.users {
		if x.Login == u.Login {
			return auth.User{}, auth.ErrExists
		}
	}
	u.ID = m.id()
	m.users[u.ID] = u
	return u, nil
}

func (m *MemStore) UserByLogin(_ context.Context, login string) (auth.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, u := range m.users {
		if u.Login == login {
			return u, nil
		}
	}
	return auth.User{}, auth.ErrNotFound
}

func (m *MemStore) UserByID(_ context.Context, id int64) (auth.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return auth.User{}, auth.ErrNotFound
	}
	return u, nil
}

func (m *MemStore) HasAdmin(context.Context) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, u := range m.users {
		if u.Role == auth.RoleAdmin {
			return true, nil
		}
	}
	return false, nil
}

func (m *MemStore) SetPassword(_ context.Context, userID int64, hash string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[userID]
	if !ok {
		return auth.ErrNotFound
	}
	u.PasswordHash = hash
	m.users[userID] = u
	return nil
}

func (m *MemStore) DisableUser(_ context.Context, userID int64, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[userID]
	if !ok {
		return auth.ErrNotFound
	}
	u.DisabledAt = &at
	m.users[userID] = u
	return nil
}

func (m *MemStore) CreateSession(_ context.Context, s auth.Session) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.sessions[s.TokenHash]; ok {
		return auth.ErrExists
	}
	m.sessions[s.TokenHash] = s
	return nil
}

func (m *MemStore) SessionByHash(_ context.Context, tokenHash string) (auth.Session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.sessions[tokenHash]
	if !ok {
		return auth.Session{}, auth.ErrNotFound
	}
	return s, nil
}

func (m *MemStore) TouchSession(_ context.Context, tokenHash string, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.sessions[tokenHash]
	if !ok {
		return auth.ErrNotFound
	}
	s.LastSeenAt = at
	m.sessions[tokenHash] = s
	return nil
}

func (m *MemStore) DeleteSession(_ context.Context, tokenHash string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.sessions, tokenHash)
	return nil
}

func (m *MemStore) DeleteUserSessions(_ context.Context, userID int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, s := range m.sessions {
		if s.UserID == userID {
			delete(m.sessions, k)
		}
	}
	return nil
}

func (m *MemStore) Attempt(_ context.Context, login, ip string) (auth.Attempt, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	a, ok := m.attempts[[2]string{login, ip}]
	if !ok {
		return auth.Attempt{Login: login, IP: ip}, nil
	}
	return a, nil
}

func (m *MemStore) RecordFailure(_ context.Context, login, ip string, now time.Time) (auth.Attempt, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	k := [2]string{login, ip}
	a, ok := m.attempts[k]
	if !ok {
		a = auth.Attempt{Login: login, IP: ip}
	}
	a = auth.NextFailure(a, now)
	m.attempts[k] = a
	return a, nil
}

func (m *MemStore) ClearAttempt(_ context.Context, login, ip string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.attempts, [2]string{login, ip})
	return nil
}

func (m *MemStore) CreateToken(_ context.Context, t auth.Token) (auth.Token, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, x := range m.tokens {
		if x.TokenHash == t.TokenHash {
			return auth.Token{}, auth.ErrExists
		}
	}
	t.ID = m.id()
	m.tokens[t.ID] = t
	return t, nil
}

func (m *MemStore) TokenByHash(_ context.Context, tokenHash string) (auth.Token, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, t := range m.tokens {
		if t.TokenHash == tokenHash {
			return t, nil
		}
	}
	return auth.Token{}, auth.ErrNotFound
}

func (m *MemStore) RevokeTokens(_ context.Context, userID int64, kind auth.TokenKind, at time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, t := range m.tokens {
		if t.UserID == userID && t.Kind == kind && t.UsedAt == nil {
			t.UsedAt = &at
			m.tokens[id] = t
		}
	}
	return nil
}

func (m *MemStore) ConsumeToken(_ context.Context, tokenID int64, at time.Time, passwordHash string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.tokens[tokenID]
	if !ok {
		return auth.ErrNotFound
	}
	if t.UsedAt != nil {
		return auth.ErrTokenUsed
	}
	u, ok := m.users[t.UserID]
	if !ok {
		return auth.ErrNotFound
	}
	t.UsedAt = &at
	m.tokens[tokenID] = t
	u.PasswordHash = passwordHash
	m.users[u.ID] = u
	return nil
}

// Snapshots for assertions.

func (m *MemStore) Users() []auth.User {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]auth.User, 0, len(m.users))
	for _, u := range m.users {
		out = append(out, u)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (m *MemStore) Sessions() []auth.Session {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]auth.Session, 0, len(m.sessions))
	for _, s := range m.sessions {
		out = append(out, s)
	}
	return out
}

func (m *MemStore) Tokens() []auth.Token {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]auth.Token, 0, len(m.tokens))
	for _, t := range m.tokens {
		out = append(out, t)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

var seq atomic.Int64

// unique keeps rows of parallel or repeated runs apart in a shared database.
func unique(prefix string) string {
	return fmt.Sprintf("%s-%d-%d@example.com", prefix, time.Now().UnixNano(), seq.Add(1))
}

// StoreSuite is the behaviour every auth.Store must show. It runs against
// MemStore in unit tests and against the PostgreSQL store in integration
// tests, so the double cannot drift from the real thing.
func StoreSuite(t *testing.T, newStore func(t *testing.T) auth.Store) {
	ctx := context.Background()
	now := time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)

	t.Run("users", func(t *testing.T) {
		s := newStore(t)
		login := unique("user")
		u, err := s.CreateUser(ctx, auth.User{Login: login, Role: auth.RoleUser, CreatedAt: now})
		if err != nil || u.ID == 0 {
			t.Fatalf("CreateUser: %+v %v", u, err)
		}
		if _, err := s.CreateUser(ctx, auth.User{Login: login, Role: auth.RoleUser, CreatedAt: now}); !errors.Is(err, auth.ErrExists) {
			t.Fatalf("duplicate login: err = %v, want ErrExists", err)
		}
		got, err := s.UserByLogin(ctx, login)
		if err != nil || got.ID != u.ID || got.PasswordHash != "" {
			t.Fatalf("UserByLogin: %+v %v", got, err)
		}
		if _, err := s.UserByLogin(ctx, unique("nobody")); !errors.Is(err, auth.ErrNotFound) {
			t.Fatalf("unknown login: err = %v, want ErrNotFound", err)
		}
		if err := s.SetPassword(ctx, u.ID, "hash-1"); err != nil {
			t.Fatal(err)
		}
		if got, _ := s.UserByID(ctx, u.ID); got.PasswordHash != "hash-1" {
			t.Fatalf("SetPassword not stored: %+v", got)
		}
		if err := s.DisableUser(ctx, u.ID, now); err != nil {
			t.Fatal(err)
		}
		if got, _ := s.UserByID(ctx, u.ID); got.DisabledAt == nil {
			t.Fatal("DisableUser not stored")
		}
	})

	t.Run("admin", func(t *testing.T) {
		s := newStore(t)
		if _, err := s.CreateUser(ctx, auth.User{Login: unique("admin"), Role: auth.RoleAdmin, CreatedAt: now}); err != nil {
			t.Fatal(err)
		}
		if ok, err := s.HasAdmin(ctx); err != nil || !ok {
			t.Fatalf("HasAdmin = %v, %v", ok, err)
		}
	})

	t.Run("sessions", func(t *testing.T) {
		s := newStore(t)
		u, err := s.CreateUser(ctx, auth.User{Login: unique("sess"), Role: auth.RoleUser, CreatedAt: now})
		if err != nil {
			t.Fatal(err)
		}
		a := auth.Session{TokenHash: unique("hash-a"), UserID: u.ID, CSRFToken: "csrf-a",
			CreatedAt: now, LastSeenAt: now, ExpiresAt: now.Add(auth.SessionMaxAge), IP: "192.0.2.1", UserAgent: "test"}
		b := a
		b.TokenHash, b.CSRFToken = unique("hash-b"), "csrf-b"
		for _, x := range []auth.Session{a, b} {
			if err := s.CreateSession(ctx, x); err != nil {
				t.Fatal(err)
			}
		}
		got, err := s.SessionByHash(ctx, a.TokenHash)
		if err != nil || got.UserID != u.ID || got.CSRFToken != "csrf-a" || !got.ExpiresAt.Equal(a.ExpiresAt) {
			t.Fatalf("SessionByHash: %+v %v", got, err)
		}
		later := now.Add(time.Hour)
		if err := s.TouchSession(ctx, a.TokenHash, later); err != nil {
			t.Fatal(err)
		}
		if got, _ := s.SessionByHash(ctx, a.TokenHash); !got.LastSeenAt.Equal(later) {
			t.Fatalf("TouchSession: LastSeenAt = %v", got.LastSeenAt)
		}
		if err := s.DeleteSession(ctx, a.TokenHash); err != nil {
			t.Fatal(err)
		}
		if _, err := s.SessionByHash(ctx, a.TokenHash); !errors.Is(err, auth.ErrNotFound) {
			t.Fatalf("deleted session: err = %v", err)
		}
		if err := s.DeleteUserSessions(ctx, u.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := s.SessionByHash(ctx, b.TokenHash); !errors.Is(err, auth.ErrNotFound) {
			t.Fatalf("DeleteUserSessions left a session: err = %v", err)
		}
	})

	t.Run("attempts", func(t *testing.T) {
		s := newStore(t)
		login := unique("att")
		a, err := s.Attempt(ctx, login, "192.0.2.1")
		if err != nil || a.FailedCount != 0 || !a.BlockedUntil.IsZero() {
			t.Fatalf("fresh pair: %+v %v", a, err)
		}
		for i := 1; i <= auth.MaxFailures; i++ {
			got, err := s.RecordFailure(ctx, login, "192.0.2.1", now)
			if err != nil {
				t.Fatal(err)
			}
			if i < auth.MaxFailures && (got.FailedCount != i || !got.WindowStartedAt.Equal(now)) {
				t.Fatalf("failure %d: %+v", i, got)
			}
			if i == auth.MaxFailures && (got.Blocks != 1 || !got.BlockedUntil.Equal(now.Add(auth.BlockFor)) || got.FailedCount != 0) {
				t.Fatalf("failure %d must block: %+v", i, got)
			}
		}
		got, _ := s.Attempt(ctx, login, "192.0.2.1")
		if got.Blocks != 1 || !got.BlockedUntil.Equal(now.Add(auth.BlockFor)) {
			t.Fatalf("stored attempt: %+v", got)
		}
		if other, _ := s.Attempt(ctx, login, "192.0.2.2"); other.FailedCount != 0 || other.Blocks != 0 {
			t.Fatal("attempts leak across IPs")
		}
		if err := s.ClearAttempt(ctx, login, "192.0.2.1"); err != nil {
			t.Fatal(err)
		}
		if got, _ := s.Attempt(ctx, login, "192.0.2.1"); got.FailedCount != 0 || got.Blocks != 0 {
			t.Fatalf("cleared attempt: %+v", got)
		}
	})

	t.Run("concurrent failures all count", func(t *testing.T) {
		s := newStore(t)
		login := unique("race")
		n := auth.MaxFailures - 1
		var wg sync.WaitGroup
		errs := make(chan error, n)
		for range n {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, err := s.RecordFailure(ctx, login, "192.0.2.9", now); err != nil {
					errs <- err
				}
			}()
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			t.Fatal(err)
		}
		if got, _ := s.Attempt(ctx, login, "192.0.2.9"); got.FailedCount != n {
			t.Fatalf("failed_count = %d after %d parallel failures", got.FailedCount, n)
		}
	})

	t.Run("tokens", func(t *testing.T) {
		s := newStore(t)
		u, err := s.CreateUser(ctx, auth.User{Login: unique("tok"), Role: auth.RoleUser, CreatedAt: now})
		if err != nil {
			t.Fatal(err)
		}
		tok, err := s.CreateToken(ctx, auth.Token{Kind: auth.KindReset, TokenHash: unique("th"), UserID: u.ID, ExpiresAt: now.Add(time.Hour)})
		if err != nil || tok.ID == 0 {
			t.Fatalf("CreateToken: %+v %v", tok, err)
		}
		got, err := s.TokenByHash(ctx, tok.TokenHash)
		if err != nil || got.ID != tok.ID || got.UsedAt != nil {
			t.Fatalf("TokenByHash: %+v %v", got, err)
		}
		if err := s.ConsumeToken(ctx, tok.ID, now, "hash-new"); err != nil {
			t.Fatal(err)
		}
		if got, _ := s.UserByID(ctx, u.ID); got.PasswordHash != "hash-new" {
			t.Fatal("ConsumeToken did not set the password")
		}
		if err := s.ConsumeToken(ctx, tok.ID, now, "hash-again"); !errors.Is(err, auth.ErrTokenUsed) {
			t.Fatalf("second ConsumeToken: err = %v, want ErrTokenUsed", err)
		}
		if got, _ := s.UserByID(ctx, u.ID); got.PasswordHash != "hash-new" {
			t.Fatal("a used token changed the password")
		}

		old, _ := s.CreateToken(ctx, auth.Token{Kind: auth.KindReset, TokenHash: unique("th"), UserID: u.ID, ExpiresAt: now.Add(time.Hour)})
		invite, _ := s.CreateToken(ctx, auth.Token{Kind: auth.KindInvite, TokenHash: unique("th"), UserID: u.ID, ExpiresAt: now.Add(time.Hour)})
		if err := s.RevokeTokens(ctx, u.ID, auth.KindReset, now); err != nil {
			t.Fatal(err)
		}
		if got, _ := s.TokenByHash(ctx, old.TokenHash); got.UsedAt == nil {
			t.Fatal("RevokeTokens left a reset token usable")
		}
		if got, _ := s.TokenByHash(ctx, invite.TokenHash); got.UsedAt != nil {
			t.Fatal("RevokeTokens touched another kind")
		}
	})
}
