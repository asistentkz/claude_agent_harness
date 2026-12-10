// Package auth is sign-in by invitation: accounts, sessions in the database,
// CSRF, brute-force blocking and one-time links (guides/auth.md). Secrets are
// kept only as hashes; the open values exist only with their owner.
package auth

import (
	"context"
	"errors"
	"time"
)

type Role string

const (
	RoleAdmin Role = "admin"
	RoleUser  Role = "user"
)

type TokenKind string

const (
	KindInvite TokenKind = "invite"
	KindReset  TokenKind = "reset"
)

const (
	MaxFailures   = 5
	FailureWindow = 15 * time.Minute
	BlockFor      = 15 * time.Minute
	MaxBlock      = 24 * time.Hour

	SessionMaxAge = 14 * 24 * time.Hour
	IdleTimeout   = 24 * time.Hour
	// TouchEvery spares the database a write on every request.
	TouchEvery = time.Minute

	InviteTTL     = 7 * 24 * time.Hour
	ResetTTL      = time.Hour
	PreSessionTTL = time.Hour

	MinPassword = 12
	MaxPassword = 128
	MaxLogin    = 254

	CSRFField  = "_csrf"
	CSRFHeader = "X-CSRF-Token"

	minSecret = 32
)

var (
	ErrNotFound    = errors.New("auth: not found")
	ErrExists      = errors.New("auth: already exists")
	ErrTokenUsed   = errors.New("auth: token already used")
	ErrAdminExists = errors.New("auth: an admin already exists")

	ErrInvalidLogin = errors.New("auth: login must be 1 to 254 characters")
	// ErrWeakPassword wraps the reason; the reason is safe to show.
	ErrWeakPassword = errors.New("auth: weak password")
	// ErrInvalidCredentials is the only answer to a failed sign-in, whatever
	// the cause: unknown login, wrong password, no password yet, disabled.
	ErrInvalidCredentials = errors.New("auth: invalid login or password")
	ErrNoSession          = errors.New("auth: no session")
	// ErrInvalidToken covers unknown, used and expired links alike.
	ErrInvalidToken = errors.New("auth: invalid or expired link")
	// ErrBusy: every password hashing slot stayed taken too long; the
	// handler answers 503 with Retry-After instead of queueing forever.
	ErrBusy = errors.New("auth: password hashing is busy")
)

// BlockedError is a sign-in refused because the login and IP pair is
// blocked. It reads as ErrInvalidCredentials so the answer does not differ;
// only Retry-After is added.
type BlockedError struct {
	RetryAfter time.Duration
}

func (e *BlockedError) Error() string        { return ErrInvalidCredentials.Error() }
func (e *BlockedError) Is(target error) bool { return target == ErrInvalidCredentials }

type User struct {
	ID           int64
	Login        string
	PasswordHash string
	Role         Role
	DisabledAt   *time.Time
	CreatedAt    time.Time
}

type Session struct {
	TokenHash  string
	UserID     int64
	CSRFToken  string
	CreatedAt  time.Time
	LastSeenAt time.Time
	ExpiresAt  time.Time
	IP         string
	UserAgent  string
}

type Attempt struct {
	Login           string
	IP              string
	FailedCount     int
	WindowStartedAt time.Time
	BlockedUntil    time.Time
	Blocks          int
}

type Token struct {
	ID        int64
	Kind      TokenKind
	TokenHash string
	UserID    int64
	ExpiresAt time.Time
	UsedAt    *time.Time
	// CreatedBy is the admin who issued it; 0 for the CLI.
	CreatedBy int64
}

// Current is the signed-in user and session; User carries no password hash.
type Current struct {
	User    User
	Session Session
}

// Store keeps accounts, sessions, attempts and tokens. Lookups that find
// nothing return ErrNotFound; a duplicate login or hash returns ErrExists.
type Store interface {
	CreateUser(ctx context.Context, u User) (User, error)
	UserByLogin(ctx context.Context, login string) (User, error)
	UserByID(ctx context.Context, id int64) (User, error)
	HasAdmin(ctx context.Context) (bool, error)
	SetPassword(ctx context.Context, userID int64, hash string) error
	DisableUser(ctx context.Context, userID int64, at time.Time) error

	CreateSession(ctx context.Context, s Session) error
	SessionByHash(ctx context.Context, tokenHash string) (Session, error)
	TouchSession(ctx context.Context, tokenHash string, at time.Time) error
	DeleteSession(ctx context.Context, tokenHash string) error
	DeleteUserSessions(ctx context.Context, userID int64) error

	// Attempt returns a zero Attempt for a pair never seen.
	Attempt(ctx context.Context, login, ip string) (Attempt, error)
	// RecordFailure applies NextFailure to the stored pair as one atomic
	// step and returns the result: parallel failures each count, none is
	// lost to a read-modify-write race.
	RecordFailure(ctx context.Context, login, ip string, now time.Time) (Attempt, error)
	ClearAttempt(ctx context.Context, login, ip string) error

	CreateToken(ctx context.Context, t Token) (Token, error)
	TokenByHash(ctx context.Context, tokenHash string) (Token, error)
	// RevokeTokens marks unused tokens of one kind as used.
	RevokeTokens(ctx context.Context, userID int64, kind TokenKind, at time.Time) error
	// ConsumeToken marks the token used and sets the password in one
	// transaction; a used token returns ErrTokenUsed and changes nothing.
	ConsumeToken(ctx context.Context, tokenID int64, at time.Time, passwordHash string) error
}
