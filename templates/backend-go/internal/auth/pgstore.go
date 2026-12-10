package auth

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PGStore is the Store on the service's PostgreSQL (migrations/*_auth.sql).
type PGStore struct {
	pool *pgxpool.Pool
}

var _ Store = (*PGStore)(nil)

func NewPGStore(pool *pgxpool.Pool) *PGStore { return &PGStore{pool: pool} }

func isUniqueViolation(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "23505"
}

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func nullTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func timeOrZero(t *time.Time) time.Time {
	if t == nil {
		return time.Time{}
	}
	return *t
}

func scanUser(row pgx.Row) (User, error) {
	var u User
	var role string
	err := row.Scan(&u.ID, &u.Login, &u.PasswordHash, &role, &u.DisabledAt, &u.CreatedAt)
	u.Role = Role(role)
	return u, notFound(err)
}

func (p *PGStore) CreateUser(ctx context.Context, u User) (User, error) {
	err := p.pool.QueryRow(ctx,
		"INSERT INTO users (login, password_hash, role, created_at) VALUES ($1, $2, $3, $4) RETURNING id",
		u.Login, u.PasswordHash, string(u.Role), u.CreatedAt).Scan(&u.ID)
	if isUniqueViolation(err) {
		return User{}, ErrExists
	}
	return u, err
}

func (p *PGStore) UserByLogin(ctx context.Context, login string) (User, error) {
	return scanUser(p.pool.QueryRow(ctx, "SELECT id, login, password_hash, role, disabled_at, created_at FROM users WHERE login = $1", login))
}

func (p *PGStore) UserByID(ctx context.Context, id int64) (User, error) {
	return scanUser(p.pool.QueryRow(ctx, "SELECT id, login, password_hash, role, disabled_at, created_at FROM users WHERE id = $1", id))
}

func (p *PGStore) HasAdmin(ctx context.Context) (bool, error) {
	var ok bool
	err := p.pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM users WHERE role = $1)", string(RoleAdmin)).Scan(&ok)
	return ok, err
}

func (p *PGStore) exec(ctx context.Context, sql string, args ...any) error {
	tag, err := p.pool.Exec(ctx, sql, args...)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (p *PGStore) SetPassword(ctx context.Context, userID int64, hash string) error {
	return p.exec(ctx, "UPDATE users SET password_hash = $2 WHERE id = $1", userID, hash)
}

func (p *PGStore) DisableUser(ctx context.Context, userID int64, at time.Time) error {
	return p.exec(ctx, "UPDATE users SET disabled_at = $2 WHERE id = $1", userID, at)
}

func (p *PGStore) CreateSession(ctx context.Context, s Session) error {
	_, err := p.pool.Exec(ctx,
		`INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at, ip, user_agent)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		s.TokenHash, s.UserID, s.CSRFToken, s.CreatedAt, s.LastSeenAt, s.ExpiresAt, s.IP, s.UserAgent)
	if isUniqueViolation(err) {
		return ErrExists
	}
	return err
}

func (p *PGStore) SessionByHash(ctx context.Context, tokenHash string) (Session, error) {
	var s Session
	err := p.pool.QueryRow(ctx,
		`SELECT token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at, ip, user_agent
		 FROM sessions WHERE token_hash = $1`, tokenHash).
		Scan(&s.TokenHash, &s.UserID, &s.CSRFToken, &s.CreatedAt, &s.LastSeenAt, &s.ExpiresAt, &s.IP, &s.UserAgent)
	return s, notFound(err)
}

func (p *PGStore) TouchSession(ctx context.Context, tokenHash string, at time.Time) error {
	return p.exec(ctx, "UPDATE sessions SET last_seen_at = $2 WHERE token_hash = $1", tokenHash, at)
}

func (p *PGStore) DeleteSession(ctx context.Context, tokenHash string) error {
	_, err := p.pool.Exec(ctx, "DELETE FROM sessions WHERE token_hash = $1", tokenHash)
	return err
}

func (p *PGStore) DeleteUserSessions(ctx context.Context, userID int64) error {
	_, err := p.pool.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1", userID)
	return err
}

func (p *PGStore) Attempt(ctx context.Context, login, ip string) (Attempt, error) {
	a := Attempt{Login: login, IP: ip}
	var window, blocked *time.Time
	err := p.pool.QueryRow(ctx,
		"SELECT failed_count, window_started_at, blocked_until, blocks FROM login_attempts WHERE login = $1 AND ip = $2",
		login, ip).Scan(&a.FailedCount, &window, &blocked, &a.Blocks)
	if errors.Is(err, pgx.ErrNoRows) {
		return a, nil
	}
	a.WindowStartedAt, a.BlockedUntil = timeOrZero(window), timeOrZero(blocked)
	return a, err
}

// RecordFailure locks the pair's row for the transaction, so concurrent
// failures queue up and each one counts.
func (p *PGStore) RecordFailure(ctx context.Context, login, ip string, now time.Time) (Attempt, error) {
	var out Attempt
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			"INSERT INTO login_attempts (login, ip) VALUES ($1, $2) ON CONFLICT (login, ip) DO NOTHING",
			login, ip); err != nil {
			return err
		}
		a := Attempt{Login: login, IP: ip}
		var window, blocked *time.Time
		if err := tx.QueryRow(ctx,
			"SELECT failed_count, window_started_at, blocked_until, blocks FROM login_attempts WHERE login = $1 AND ip = $2 FOR UPDATE",
			login, ip).Scan(&a.FailedCount, &window, &blocked, &a.Blocks); err != nil {
			return err
		}
		a.WindowStartedAt, a.BlockedUntil = timeOrZero(window), timeOrZero(blocked)
		out = NextFailure(a, now)
		_, err := tx.Exec(ctx,
			`UPDATE login_attempts SET failed_count = $3, window_started_at = $4, blocked_until = $5, blocks = $6
			 WHERE login = $1 AND ip = $2`,
			login, ip, out.FailedCount, nullTime(out.WindowStartedAt), nullTime(out.BlockedUntil), out.Blocks)
		return err
	})
	if err != nil {
		return Attempt{}, err
	}
	return out, nil
}

func (p *PGStore) ClearAttempt(ctx context.Context, login, ip string) error {
	_, err := p.pool.Exec(ctx, "DELETE FROM login_attempts WHERE login = $1 AND ip = $2", login, ip)
	return err
}

func (p *PGStore) CreateToken(ctx context.Context, t Token) (Token, error) {
	err := p.pool.QueryRow(ctx,
		`INSERT INTO auth_tokens (kind, token_hash, user_id, expires_at, created_by)
		 VALUES ($1, $2, $3, $4, NULLIF($5::bigint, 0)) RETURNING id`,
		string(t.Kind), t.TokenHash, t.UserID, t.ExpiresAt, t.CreatedBy).Scan(&t.ID)
	if isUniqueViolation(err) {
		return Token{}, ErrExists
	}
	return t, err
}

func (p *PGStore) TokenByHash(ctx context.Context, tokenHash string) (Token, error) {
	var t Token
	var kind string
	err := p.pool.QueryRow(ctx,
		`SELECT id, kind, token_hash, user_id, expires_at, used_at, COALESCE(created_by, 0)
		 FROM auth_tokens WHERE token_hash = $1`, tokenHash).
		Scan(&t.ID, &kind, &t.TokenHash, &t.UserID, &t.ExpiresAt, &t.UsedAt, &t.CreatedBy)
	t.Kind = TokenKind(kind)
	return t, notFound(err)
}

func (p *PGStore) RevokeTokens(ctx context.Context, userID int64, kind TokenKind, at time.Time) error {
	_, err := p.pool.Exec(ctx,
		"UPDATE auth_tokens SET used_at = $3 WHERE user_id = $1 AND kind = $2 AND used_at IS NULL",
		userID, string(kind), at)
	return err
}

func (p *PGStore) ConsumeToken(ctx context.Context, tokenID int64, at time.Time, passwordHash string) error {
	return pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		var userID int64
		err := tx.QueryRow(ctx,
			"UPDATE auth_tokens SET used_at = $2 WHERE id = $1 AND used_at IS NULL RETURNING user_id",
			tokenID, at).Scan(&userID)
		if errors.Is(err, pgx.ErrNoRows) {
			var exists bool
			if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM auth_tokens WHERE id = $1)", tokenID).Scan(&exists); err != nil {
				return err
			}
			if exists {
				return ErrTokenUsed
			}
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, "UPDATE users SET password_hash = $2 WHERE id = $1", userID, passwordHash)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// Cleanup deletes what can no longer be used, so the tables do not grow
// forever: dead sessions, attempt rows idle past the longest block, tokens
// expired a month ago. Run it from a background job under db.Exclusive.
func (p *PGStore) Cleanup(ctx context.Context, now time.Time) error {
	if _, err := p.pool.Exec(ctx,
		"DELETE FROM sessions WHERE expires_at <= $1 OR last_seen_at < $2",
		now, now.Add(-IdleTimeout)); err != nil {
		return err
	}
	if _, err := p.pool.Exec(ctx,
		`DELETE FROM login_attempts
		 WHERE (blocked_until IS NULL AND window_started_at IS NULL)
		    OR GREATEST(blocked_until, window_started_at) < $1`,
		now.Add(-MaxBlock)); err != nil {
		return err
	}
	_, err := p.pool.Exec(ctx, "DELETE FROM auth_tokens WHERE expires_at < $1", now.Add(-30*24*time.Hour))
	return err
}
