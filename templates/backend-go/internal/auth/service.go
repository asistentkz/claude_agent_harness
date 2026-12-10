package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type Config struct {
	Store Store
	// Hasher defaults to argon2id with DefaultArgon2.
	Hasher Hasher
	// Now defaults to time.Now; tests pass a fake clock.
	Now func() time.Time
	// Secure sets the Secure flag and the __Host- cookie prefix.
	Secure bool
	// Secret signs the pre-session CSRF cookie; at least 32 bytes.
	Secret []byte
}

type Service struct {
	store  Store
	hasher Hasher
	now    func() time.Time
	secure bool
	secret []byte

	dummyMu sync.Mutex
	dummy   string
}

func New(c Config) (*Service, error) {
	if c.Store == nil {
		return nil, errors.New("auth: Config.Store is nil")
	}
	if len(c.Secret) < minSecret {
		return nil, fmt.Errorf("auth: Config.Secret is shorter than %d bytes", minSecret)
	}
	s := &Service{store: c.Store, hasher: c.Hasher, now: c.Now, secure: c.Secure, secret: c.Secret}
	if s.hasher == nil {
		s.hasher = NewArgon2(DefaultArgon2)
	}
	if s.now == nil {
		s.now = time.Now
	}
	return s, nil
}

// NormalizeLogin trims and lowercases: "  Boss@Example.COM " is "boss@example.com".
func NormalizeLogin(login string) string {
	return strings.ToLower(strings.TrimSpace(login))
}

// HashToken is the stored form of a session, invite or reset token.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func newToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("auth: random token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func validLogin(login string) error {
	if n := utf8.RuneCountInString(login); n == 0 || n > MaxLogin {
		return ErrInvalidLogin
	}
	return nil
}

// dummyHash is verified when there is no real hash to check, so an unknown
// login costs as much time as a wrong password. It is made by the
// configured hasher, so its parameters match real hashes. A failure (ErrBusy
// under load) is not kept: the next call tries again.
func (s *Service) dummyHash() (string, error) {
	s.dummyMu.Lock()
	defer s.dummyMu.Unlock()
	if s.dummy != "" {
		return s.dummy, nil
	}
	pw, err := newToken()
	if err != nil {
		return "", err
	}
	h, err := s.hasher.Hash(pw)
	if err != nil {
		slog.Error("auth: dummy hash", "err", err)
		return "", err
	}
	s.dummy = h
	return h, nil
}

// CreateUser makes an account with a password (CLI, tests, admin tools).
func (s *Service) CreateUser(ctx context.Context, login, password string, role Role) (User, error) {
	login = NormalizeLogin(login)
	if err := validLogin(login); err != nil {
		return User{}, err
	}
	if role != RoleAdmin && role != RoleUser {
		return User{}, fmt.Errorf("auth: unknown role %q", role)
	}
	if err := s.CheckPassword(login, password); err != nil {
		return User{}, err
	}
	hash, err := s.hasher.Hash(password)
	if err != nil {
		return User{}, err
	}
	u, err := s.store.CreateUser(ctx, User{Login: login, PasswordHash: hash, Role: role, CreatedAt: s.now()})
	if err != nil {
		return User{}, err
	}
	u.PasswordHash = ""
	return u, nil
}

// UserByLogin finds an account; the result carries no password hash.
func (s *Service) UserByLogin(ctx context.Context, login string) (User, error) {
	u, err := s.store.UserByLogin(ctx, NormalizeLogin(login))
	u.PasswordHash = ""
	return u, err
}

// Login checks the password and opens a new session; it returns the session
// token for the cookie. Every refusal is ErrInvalidCredentials (a block is a
// *BlockedError that matches it), and every branch pays for one password
// verification, so neither the answer nor its time tells whether the login
// exists.
func (s *Service) Login(ctx context.Context, login, password, ip, userAgent string) (string, error) {
	login = NormalizeLogin(login)
	now := s.now()

	if validLogin(login) != nil {
		dummy, err := s.dummyHash()
		if err != nil {
			return "", err
		}
		if _, err := s.hasher.Verify(dummy, password); errors.Is(err, ErrBusy) {
			return "", err
		}
		return "", ErrInvalidCredentials
	}

	key := attemptKey(ip)
	att, err := s.store.Attempt(ctx, login, key)
	if err != nil {
		return "", err
	}
	if att.BlockedUntil.After(now) {
		slog.WarnContext(ctx, "login_blocked", "login", logID(login), "ip", maskIP(ip))
		return "", &BlockedError{RetryAfter: att.BlockedUntil.Sub(now)}
	}

	u, err := s.store.UserByLogin(ctx, login)
	found := err == nil
	if err != nil && !errors.Is(err, ErrNotFound) {
		return "", err
	}
	usable := found && u.PasswordHash != "" && u.DisabledAt == nil
	hash := u.PasswordHash
	if !usable {
		if hash, err = s.dummyHash(); err != nil {
			return "", err
		}
	}
	ok, verr := s.hasher.Verify(hash, password)
	if errors.Is(verr, ErrBusy) {
		return "", verr
	}
	if verr != nil && usable {
		slog.ErrorContext(ctx, "auth: stored password hash is unreadable", "user_id", u.ID)
	}
	if !usable || !ok || verr != nil {
		if _, err := s.store.RecordFailure(ctx, login, key, now); err != nil {
			return "", err
		}
		slog.InfoContext(ctx, "login_failed", "login", logID(login), "ip", maskIP(ip))
		return "", ErrInvalidCredentials
	}

	if err := s.store.ClearAttempt(ctx, login, key); err != nil {
		return "", err
	}
	if s.hasher.NeedsRehash(hash) {
		if fresh, err := s.hasher.Hash(password); err == nil {
			if err := s.store.SetPassword(ctx, u.ID, fresh); err != nil {
				slog.WarnContext(ctx, "auth: rehash not saved", "user_id", u.ID, "err", err)
			}
		}
	}
	return s.openSession(ctx, u.ID, ip, userAgent, now)
}

// NextFailure is a pair after one more failure: MaxFailures within
// FailureWindow block it. Each block in a row lasts twice as long, up to
// MaxBlock; the streak ends only with a successful sign-in. Stores apply it
// inside RecordFailure, atomically.
func NextFailure(a Attempt, now time.Time) Attempt {
	if a.WindowStartedAt.IsZero() || now.Sub(a.WindowStartedAt) > FailureWindow {
		a.FailedCount, a.WindowStartedAt = 0, now
	}
	a.FailedCount++
	if a.FailedCount >= MaxFailures {
		a.Blocks++
		block := BlockFor
		for i := 1; i < a.Blocks && block < MaxBlock; i++ {
			block *= 2
		}
		a.BlockedUntil = now.Add(min(block, MaxBlock))
		a.FailedCount, a.WindowStartedAt = 0, time.Time{}
	}
	return a
}

// attemptKey is the address part of the brute-force key: an IPv4 address
// as is, an IPv6 client by its /64, which one client owns whole.
func attemptKey(ip string) string {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return ip
	}
	a = a.Unmap()
	if a.Is6() {
		if p, err := a.Prefix(64); err == nil {
			return p.String()
		}
	}
	return a.String()
}

func (s *Service) openSession(ctx context.Context, userID int64, ip, userAgent string, now time.Time) (string, error) {
	tok, err := newToken()
	if err != nil {
		return "", err
	}
	csrf, err := newToken()
	if err != nil {
		return "", err
	}
	if len(userAgent) > 256 {
		userAgent = strings.ToValidUTF8(userAgent[:256], "")
	}
	err = s.store.CreateSession(ctx, Session{
		TokenHash:  HashToken(tok),
		UserID:     userID,
		CSRFToken:  csrf,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  now.Add(SessionMaxAge),
		IP:         ip,
		UserAgent:  userAgent,
	})
	if err != nil {
		return "", err
	}
	return tok, nil
}

// Logout closes the session of token; an unknown token is not an error.
func (s *Service) Logout(ctx context.Context, token string) error {
	if token == "" {
		return nil
	}
	return s.store.DeleteSession(ctx, HashToken(token))
}

// Authenticate resolves a session token. Expired, idle and unknown sessions
// are ErrNoSession; a disabled user loses every session here.
func (s *Service) Authenticate(ctx context.Context, token string) (Current, error) {
	if token == "" {
		return Current{}, ErrNoSession
	}
	th := HashToken(token)
	sess, err := s.store.SessionByHash(ctx, th)
	if errors.Is(err, ErrNotFound) {
		return Current{}, ErrNoSession
	}
	if err != nil {
		return Current{}, err
	}
	now := s.now()
	if !now.Before(sess.ExpiresAt) || now.Sub(sess.LastSeenAt) > IdleTimeout {
		return Current{}, s.revoke(ctx, th)
	}
	u, err := s.store.UserByID(ctx, sess.UserID)
	if errors.Is(err, ErrNotFound) {
		return Current{}, s.revoke(ctx, th)
	}
	if err != nil {
		return Current{}, err
	}
	if u.DisabledAt != nil {
		if err := s.store.DeleteUserSessions(ctx, u.ID); err != nil {
			return Current{}, err
		}
		slog.InfoContext(ctx, "session_revoked", "user_id", u.ID, "reason", "disabled")
		return Current{}, ErrNoSession
	}
	if now.Sub(sess.LastSeenAt) >= TouchEvery {
		if err := s.store.TouchSession(ctx, th, now); err != nil {
			return Current{}, err
		}
		sess.LastSeenAt = now
	}
	u.PasswordHash = ""
	return Current{User: u, Session: sess}, nil
}

func (s *Service) revoke(ctx context.Context, tokenHash string) error {
	if err := s.store.DeleteSession(ctx, tokenHash); err != nil {
		return err
	}
	return ErrNoSession
}

// CreateFirstAdmin makes the first admin without a password and returns the
// invite token. Only while there is no admin: never "the first to sign up".
func (s *Service) CreateFirstAdmin(ctx context.Context, login string) (string, error) {
	has, err := s.store.HasAdmin(ctx)
	if err != nil {
		return "", err
	}
	if has {
		return "", ErrAdminExists
	}
	return s.invite(ctx, login, RoleAdmin, 0)
}

// Invite makes a user without a password and returns the invite token.
func (s *Service) Invite(ctx context.Context, login string, createdBy int64) (string, error) {
	return s.invite(ctx, login, RoleUser, createdBy)
}

func (s *Service) invite(ctx context.Context, login string, role Role, createdBy int64) (string, error) {
	login = NormalizeLogin(login)
	if err := validLogin(login); err != nil {
		return "", err
	}
	u, err := s.store.CreateUser(ctx, User{Login: login, Role: role, CreatedAt: s.now()})
	if err != nil {
		return "", err
	}
	return s.issue(ctx, u.ID, KindInvite, InviteTTL, createdBy)
}

// IssueReset returns a reset token for the user; older reset tokens die.
func (s *Service) IssueReset(ctx context.Context, userID int64, createdBy int64) (string, error) {
	if _, err := s.store.UserByID(ctx, userID); err != nil {
		return "", err
	}
	return s.issue(ctx, userID, KindReset, ResetTTL, createdBy)
}

func (s *Service) issue(ctx context.Context, userID int64, kind TokenKind, ttl time.Duration, createdBy int64) (string, error) {
	now := s.now()
	if err := s.store.RevokeTokens(ctx, userID, kind, now); err != nil {
		return "", err
	}
	tok, err := newToken()
	if err != nil {
		return "", err
	}
	_, err = s.store.CreateToken(ctx, Token{
		Kind:      kind,
		TokenHash: HashToken(tok),
		UserID:    userID,
		ExpiresAt: now.Add(ttl),
		CreatedBy: createdBy,
	})
	if err != nil {
		return "", err
	}
	return tok, nil
}

// SetPasswordWithToken sets the password through an invite or reset link.
// The policy is checked before the token is spent, so a rejected password
// leaves the link usable. Every session of the user is closed.
func (s *Service) SetPasswordWithToken(ctx context.Context, token, password string) error {
	t, err := s.store.TokenByHash(ctx, HashToken(token))
	if errors.Is(err, ErrNotFound) {
		return ErrInvalidToken
	}
	if err != nil {
		return err
	}
	now := s.now()
	if t.UsedAt != nil || !now.Before(t.ExpiresAt) {
		return ErrInvalidToken
	}
	u, err := s.store.UserByID(ctx, t.UserID)
	if errors.Is(err, ErrNotFound) {
		return ErrInvalidToken
	}
	if err != nil {
		return err
	}
	if u.DisabledAt != nil {
		return ErrInvalidToken
	}
	if err := s.CheckPassword(u.Login, password); err != nil {
		return err
	}
	hash, err := s.hasher.Hash(password)
	if err != nil {
		return err
	}
	switch err := s.store.ConsumeToken(ctx, t.ID, now, hash); {
	case errors.Is(err, ErrTokenUsed), errors.Is(err, ErrNotFound):
		return ErrInvalidToken
	case err != nil:
		return err
	}
	if err := s.store.DeleteUserSessions(ctx, u.ID); err != nil {
		return err
	}
	slog.InfoContext(ctx, "password_changed", "user_id", u.ID, "via", string(t.Kind))
	return nil
}

// logID stands for a login in the log: enough to group events, not to read
// the login back.
func logID(login string) string { return HashToken(login)[:12] }

// maskIP keeps the network only: /24 for IPv4, /48 for IPv6.
func maskIP(ip string) string {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return "invalid"
	}
	bits := 24
	if a.Is6() && !a.Is4In6() {
		bits = 48
	}
	p, err := a.Prefix(bits)
	if err != nil {
		return "invalid"
	}
	return p.String()
}
