package auth_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"product/internal/auth"
	"product/internal/auth/authtest"
)

const (
	goodPW = "correct horse battery"
	ip1    = "192.0.2.1"
	ip2    = "192.0.2.2"
	ua     = "test-agent"
)

var secret = []byte("0123456789abcdef0123456789abcdef")

type env struct {
	store  *authtest.MemStore
	clock  *authtest.Clock
	hasher *authtest.Hasher
	svc    *auth.Service
}

func newEnv(t *testing.T) env {
	t.Helper()
	e := env{store: authtest.NewMemStore(), clock: authtest.NewClock(), hasher: &authtest.Hasher{}}
	svc, err := auth.New(auth.Config{Store: e.store, Hasher: e.hasher, Now: e.clock.Now, Secure: true, Secret: secret})
	if err != nil {
		t.Fatal(err)
	}
	e.svc = svc
	return e
}

func (e env) user(t *testing.T, login string, role auth.Role) auth.User {
	t.Helper()
	u, err := e.svc.CreateUser(context.Background(), login, goodPW, role)
	if err != nil {
		t.Fatalf("CreateUser(%q): %v", login, err)
	}
	return u
}

func (e env) login(login, pw, ip string) (string, error) {
	return e.svc.Login(context.Background(), login, pw, ip, ua)
}

func TestNewRefusesIncompleteConfig(t *testing.T) {
	store := authtest.NewMemStore()
	if _, err := auth.New(auth.Config{Hasher: &authtest.Hasher{}, Secret: secret}); err == nil {
		t.Fatal("nil Store accepted")
	}
	if _, err := auth.New(auth.Config{Store: store, Hasher: &authtest.Hasher{}, Secret: []byte("short")}); err == nil {
		t.Fatal("secret under 32 bytes accepted")
	}
	if _, err := auth.New(auth.Config{Store: store, Secret: secret}); err != nil {
		t.Fatalf("nil Hasher and Now must default (argon2id, time.Now): %v", err)
	}
}

func TestNormalizeLogin(t *testing.T) {
	if got := auth.NormalizeLogin("  Boss@Example.COM "); got != "boss@example.com" {
		t.Fatalf("NormalizeLogin = %q", got)
	}
}

func TestHashTokenIsSHA256Hex(t *testing.T) {
	const want = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
	if got := auth.HashToken(""); got != want {
		t.Fatalf("HashToken(\"\") = %q", got)
	}
}

func TestPasswordPolicy(t *testing.T) {
	e := newEnv(t)
	tests := []struct {
		login, pw string
		ok        bool
	}{
		{"alice", "elevenchars", false},
		{"alice", "twelve chars", true},
		{"alice", strings.Repeat("x", 127) + "y", true},
		{"alice", strings.Repeat("x", 128) + "y", false},
		{"alice", "ёжикёжикёжи", false},
		{"alice", "ёжикёжикёжик", true},
		{"longlogin123", "LongLogin123", false},
		{"alice", "password1234", false},
		{"alice", "123456789012", false},
	}
	for _, tt := range tests {
		err := e.svc.CheckPassword(tt.login, tt.pw)
		if tt.ok && err != nil {
			t.Errorf("CheckPassword(%q, %q) = %v, want ok", tt.login, tt.pw, err)
		}
		if !tt.ok && !errors.Is(err, auth.ErrWeakPassword) {
			t.Errorf("CheckPassword(%q, %q) = %v, want ErrWeakPassword", tt.login, tt.pw, err)
		}
	}
}

func TestCreateUserNormalizesAndHashes(t *testing.T) {
	e := newEnv(t)
	u := e.user(t, "  Alice@Example.com ", auth.RoleUser)
	if u.Login != "alice@example.com" || u.Role != auth.RoleUser {
		t.Fatalf("user = %+v", u)
	}
	stored := e.store.Users()[0]
	if stored.PasswordHash == "" || strings.Contains(stored.PasswordHash, goodPW) {
		t.Fatalf("password stored as %q", stored.PasswordHash)
	}
	if _, err := e.svc.CreateUser(context.Background(), "alice@example.com", goodPW, auth.RoleUser); !errors.Is(err, auth.ErrExists) {
		t.Fatalf("duplicate: err = %v", err)
	}
	if _, err := e.svc.CreateUser(context.Background(), "bob", "short", auth.RoleUser); !errors.Is(err, auth.ErrWeakPassword) {
		t.Fatalf("weak password: err = %v", err)
	}
}

func TestLoginSuccessStoresOnlyTheTokenHash(t *testing.T) {
	e := newEnv(t)
	u := e.user(t, "alice", auth.RoleUser)

	tok, err := e.login("Alice ", goodPW, ip1)
	if err != nil {
		t.Fatal(err)
	}
	if len(tok) < 43 {
		t.Fatalf("token %q: want 32 random bytes in base64url", tok)
	}
	ss := e.store.Sessions()
	if len(ss) != 1 {
		t.Fatalf("sessions = %d", len(ss))
	}
	s := ss[0]
	if s.TokenHash == tok || strings.Contains(s.TokenHash, tok) || s.TokenHash != auth.HashToken(tok) {
		t.Fatalf("session stores %q for token %q: want SHA-256 only", s.TokenHash, tok)
	}
	if s.UserID != u.ID || s.CSRFToken == "" || s.IP != ip1 || s.UserAgent != ua {
		t.Fatalf("session = %+v", s)
	}
	if want := e.clock.Now().Add(auth.SessionMaxAge); !s.ExpiresAt.Equal(want) {
		t.Fatalf("ExpiresAt = %v, want %v", s.ExpiresAt, want)
	}
}

func TestEveryLoginCreatesANewSession(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)
	a, _ := e.login("alice", goodPW, ip1)
	b, _ := e.login("alice", goodPW, ip1)
	if a == "" || a == b {
		t.Fatalf("tokens %q and %q: a login must create a new session", a, b)
	}
}

func TestWrongPasswordAndUnknownLoginLookTheSame(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)

	before := e.hasher.Verifies()
	_, errWrong := e.login("alice", "wrong password!!", ip1)
	afterWrong := e.hasher.Verifies()
	_, errUnknown := e.login("nobody", "wrong password!!", ip1)
	afterUnknown := e.hasher.Verifies()

	if !errors.Is(errWrong, auth.ErrInvalidCredentials) || !errors.Is(errUnknown, auth.ErrInvalidCredentials) {
		t.Fatalf("wrong: %v, unknown: %v; both must be ErrInvalidCredentials", errWrong, errUnknown)
	}
	if errWrong.Error() != errUnknown.Error() {
		t.Fatalf("messages differ: %q vs %q", errWrong, errUnknown)
	}
	if afterWrong-before != 1 || afterUnknown-afterWrong != 1 {
		t.Fatalf("verifications: wrong password %d, unknown login %d; both branches must verify once",
			afterWrong-before, afterUnknown-afterWrong)
	}
}

func TestUserWithoutPasswordOrDisabledCannotLogIn(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	if _, err := e.svc.Invite(ctx, "invited", 0); err != nil {
		t.Fatal(err)
	}
	before := e.hasher.Verifies()
	if _, err := e.login("invited", "", ip1); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatalf("invited user without password: err = %v", err)
	}
	if e.hasher.Verifies()-before != 1 {
		t.Fatal("user without password skipped the verification: timing tells")
	}

	u := e.user(t, "gone", auth.RoleUser)
	if err := e.store.DisableUser(ctx, u.ID, e.clock.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := e.login("gone", goodPW, ip1); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatalf("disabled user: err = %v", err)
	}
}

func TestBlockAfterFiveFailuresPerLoginAndIP(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)

	for i := 0; i < auth.MaxFailures; i++ {
		if _, err := e.login("alice", "wrong password!!", ip1); !errors.Is(err, auth.ErrInvalidCredentials) {
			t.Fatalf("failure %d: err = %v", i+1, err)
		}
	}

	_, err := e.login("alice", goodPW, ip1)
	var blocked *auth.BlockedError
	if !errors.As(err, &blocked) {
		t.Fatalf("sixth attempt with the right password: err = %v, want *BlockedError", err)
	}
	if !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatal("a block must answer like a wrong password")
	}
	if blocked.RetryAfter <= 0 || blocked.RetryAfter > auth.BlockFor {
		t.Fatalf("RetryAfter = %v", blocked.RetryAfter)
	}

	if _, err := e.login("alice", goodPW, ip2); err != nil {
		t.Fatalf("other IP is blocked too: %v", err)
	}

	e.clock.Advance(auth.BlockFor + time.Second)
	if _, err := e.login("alice", goodPW, ip1); err != nil {
		t.Fatalf("block did not expire: %v", err)
	}
}

func TestUnknownLoginIsBlockedToo(t *testing.T) {
	e := newEnv(t)
	for i := 0; i < auth.MaxFailures; i++ {
		_, _ = e.login("nobody", "wrong password!!", ip1)
	}
	var blocked *auth.BlockedError
	if _, err := e.login("nobody", "wrong password!!", ip1); !errors.As(err, &blocked) {
		t.Fatalf("err = %v: an unknown login must block like a known one, or Retry-After tells them apart", err)
	}
}

func TestFailureWindowRestarts(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)
	for i := 0; i < auth.MaxFailures-1; i++ {
		_, _ = e.login("alice", "wrong password!!", ip1)
	}
	e.clock.Advance(auth.FailureWindow + time.Minute)
	for i := 0; i < auth.MaxFailures-1; i++ {
		_, _ = e.login("alice", "wrong password!!", ip1)
	}
	if _, err := e.login("alice", goodPW, ip1); err != nil {
		t.Fatalf("failures from an old window still count: %v", err)
	}
}

func TestSuccessResetsTheCounter(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)
	for i := 0; i < auth.MaxFailures-1; i++ {
		_, _ = e.login("alice", "wrong password!!", ip1)
	}
	if _, err := e.login("alice", goodPW, ip1); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < auth.MaxFailures-1; i++ {
		_, _ = e.login("alice", "wrong password!!", ip1)
	}
	if _, err := e.login("alice", goodPW, ip1); err != nil {
		t.Fatalf("success did not reset the counter: %v", err)
	}
}

func TestRepeatedBlockDoubles(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)
	fail := func() {
		for i := 0; i < auth.MaxFailures; i++ {
			_, _ = e.login("alice", "wrong password!!", ip1)
		}
	}
	fail()
	e.clock.Advance(auth.BlockFor + time.Second)
	fail()

	_, err := e.login("alice", "wrong password!!", ip1)
	var blocked *auth.BlockedError
	if !errors.As(err, &blocked) {
		t.Fatalf("second block missing: %v", err)
	}
	if blocked.RetryAfter <= auth.BlockFor || blocked.RetryAfter > 2*auth.BlockFor {
		t.Fatalf("second block RetryAfter = %v, want about %v", blocked.RetryAfter, 2*auth.BlockFor)
	}
}

func TestRehashOnLogin(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)
	e.hasher.Rehash.Store(true)
	before := e.hasher.Hashes()
	if _, err := e.login("alice", goodPW, ip1); err != nil {
		t.Fatal(err)
	}
	if e.hasher.Hashes()-before != 1 {
		t.Fatal("hash with outdated params was not rehashed on login")
	}
}

func TestAuthenticate(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	u := e.user(t, "alice", auth.RoleUser)
	tok, _ := e.login("alice", goodPW, ip1)

	cur, err := e.svc.Authenticate(ctx, tok)
	if err != nil || cur.User.ID != u.ID || cur.Session.CSRFToken == "" {
		t.Fatalf("Authenticate: %+v %v", cur, err)
	}
	if _, err := e.svc.Authenticate(ctx, "not-a-token"); !errors.Is(err, auth.ErrNoSession) {
		t.Fatalf("unknown token: err = %v", err)
	}
	if cur.User.PasswordHash != "" {
		t.Fatal("Current carries the password hash")
	}
}

func TestLastSeenIsTouchedAtMostOncePerMinute(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.user(t, "alice", auth.RoleUser)
	tok, _ := e.login("alice", goodPW, ip1)
	created := e.store.Sessions()[0].LastSeenAt

	e.clock.Advance(30 * time.Second)
	_, _ = e.svc.Authenticate(ctx, tok)
	if got := e.store.Sessions()[0].LastSeenAt; !got.Equal(created) {
		t.Fatalf("touched after 30s: %v", got)
	}
	e.clock.Advance(2 * time.Minute)
	_, _ = e.svc.Authenticate(ctx, tok)
	if got := e.store.Sessions()[0].LastSeenAt; !got.Equal(e.clock.Now()) {
		t.Fatalf("not touched after 2.5 min: %v", got)
	}
}

func TestIdleSessionExpires(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.user(t, "alice", auth.RoleUser)
	tok, _ := e.login("alice", goodPW, ip1)

	e.clock.Advance(auth.IdleTimeout - time.Hour)
	if _, err := e.svc.Authenticate(ctx, tok); err != nil {
		t.Fatalf("active session refused: %v", err)
	}
	e.clock.Advance(auth.IdleTimeout + time.Second)
	if _, err := e.svc.Authenticate(ctx, tok); !errors.Is(err, auth.ErrNoSession) {
		t.Fatalf("idle session accepted: %v", err)
	}
}

func TestSessionHasAnAbsoluteLimit(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.user(t, "alice", auth.RoleUser)
	tok, _ := e.login("alice", goodPW, ip1)

	for elapsed := time.Duration(0); elapsed < auth.SessionMaxAge-12*time.Hour; elapsed += 12 * time.Hour {
		e.clock.Advance(12 * time.Hour)
		if _, err := e.svc.Authenticate(ctx, tok); err != nil {
			t.Fatalf("refused after %v of activity: %v", elapsed, err)
		}
	}
	e.clock.Advance(13 * time.Hour)
	if _, err := e.svc.Authenticate(ctx, tok); !errors.Is(err, auth.ErrNoSession) {
		t.Fatalf("session outlived %v: %v", auth.SessionMaxAge, err)
	}
}

func TestDisabledUserLosesSessions(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	u := e.user(t, "alice", auth.RoleUser)
	tok, _ := e.login("alice", goodPW, ip1)
	_, _ = e.login("alice", goodPW, ip2)

	if err := e.store.DisableUser(ctx, u.ID, e.clock.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Authenticate(ctx, tok); !errors.Is(err, auth.ErrNoSession) {
		t.Fatalf("disabled user still signed in: %v", err)
	}
	if n := len(e.store.Sessions()); n != 0 {
		t.Fatalf("%d sessions left for a disabled user", n)
	}
}

func TestLogout(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.user(t, "alice", auth.RoleUser)
	tok, _ := e.login("alice", goodPW, ip1)
	if err := e.svc.Logout(ctx, tok); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Authenticate(ctx, tok); !errors.Is(err, auth.ErrNoSession) {
		t.Fatalf("session alive after logout: %v", err)
	}
}

func TestInviteToken(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()

	tok, err := e.svc.Invite(ctx, " Newbie ", 0)
	if err != nil {
		t.Fatal(err)
	}
	us := e.store.Users()
	if len(us) != 1 || us[0].Login != "newbie" || us[0].PasswordHash != "" || us[0].Role != auth.RoleUser {
		t.Fatalf("invited user = %+v", us)
	}
	ts := e.store.Tokens()
	if len(ts) != 1 || ts[0].Kind != auth.KindInvite || ts[0].TokenHash != auth.HashToken(tok) || ts[0].TokenHash == tok {
		t.Fatalf("token stored as %+v", ts)
	}
	if want := e.clock.Now().Add(auth.InviteTTL); !ts[0].ExpiresAt.Equal(want) {
		t.Fatalf("ExpiresAt = %v, want %v", ts[0].ExpiresAt, want)
	}
	if _, err := e.svc.Invite(ctx, "newbie", 0); !errors.Is(err, auth.ErrExists) {
		t.Fatalf("second invite for one login: err = %v", err)
	}

	if err := e.svc.SetPasswordWithToken(ctx, tok, goodPW); err != nil {
		t.Fatal(err)
	}
	if _, err := e.login("newbie", goodPW, ip1); err != nil {
		t.Fatalf("login after invite: %v", err)
	}
	if err := e.svc.SetPasswordWithToken(ctx, tok, "another good password"); !errors.Is(err, auth.ErrInvalidToken) {
		t.Fatalf("second use: err = %v, want ErrInvalidToken", err)
	}
}

func TestInviteExpires(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	tok, _ := e.svc.Invite(ctx, "late", 0)
	e.clock.Advance(auth.InviteTTL + time.Second)
	if err := e.svc.SetPasswordWithToken(ctx, tok, goodPW); !errors.Is(err, auth.ErrInvalidToken) {
		t.Fatalf("expired invite: err = %v", err)
	}
}

func TestResetToken(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	u := e.user(t, "alice", auth.RoleUser)
	session, _ := e.login("alice", goodPW, ip1)

	old, err := e.svc.IssueReset(ctx, u.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	cur, err := e.svc.IssueReset(ctx, u.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := e.svc.SetPasswordWithToken(ctx, old, "brand new password"); !errors.Is(err, auth.ErrInvalidToken) {
		t.Fatalf("older reset token still works: %v", err)
	}
	if err := e.svc.SetPasswordWithToken(ctx, cur, "brand new password"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Authenticate(ctx, session); !errors.Is(err, auth.ErrNoSession) {
		t.Fatalf("session survived a password reset: %v", err)
	}
	if _, err := e.login("alice", "brand new password", ip1); err != nil {
		t.Fatalf("new password refused: %v", err)
	}
	if _, err := e.login("alice", goodPW, ip2); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatalf("old password still works: %v", err)
	}
}

func TestResetExpiresAfterAnHour(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	u := e.user(t, "alice", auth.RoleUser)
	tok, _ := e.svc.IssueReset(ctx, u.ID, 0)
	e.clock.Advance(auth.ResetTTL + time.Second)
	if err := e.svc.SetPasswordWithToken(ctx, tok, "brand new password"); !errors.Is(err, auth.ErrInvalidToken) {
		t.Fatalf("expired reset: err = %v", err)
	}
}

func TestBadTokensAreOneError(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	if err := e.svc.SetPasswordWithToken(ctx, "never-issued", goodPW); !errors.Is(err, auth.ErrInvalidToken) {
		t.Fatalf("unknown token: err = %v", err)
	}
}

func TestWeakPasswordKeepsTheToken(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	tok, _ := e.svc.Invite(ctx, "newbie", 0)
	if err := e.svc.SetPasswordWithToken(ctx, tok, "short"); !errors.Is(err, auth.ErrWeakPassword) {
		t.Fatalf("weak password: err = %v", err)
	}
	if err := e.svc.SetPasswordWithToken(ctx, tok, goodPW); err != nil {
		t.Fatalf("token burnt by a rejected password: %v", err)
	}
}

func TestFirstAdmin(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	tok, err := e.svc.CreateFirstAdmin(ctx, "Boss")
	if err != nil {
		t.Fatal(err)
	}
	us := e.store.Users()
	if len(us) != 1 || us[0].Role != auth.RoleAdmin || us[0].Login != "boss" || us[0].PasswordHash != "" {
		t.Fatalf("first admin = %+v", us)
	}
	if err := e.svc.SetPasswordWithToken(ctx, tok, goodPW); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.CreateFirstAdmin(ctx, "intruder"); !errors.Is(err, auth.ErrAdminExists) {
		t.Fatalf("second first admin: err = %v, want ErrAdminExists", err)
	}
}

// A fresh IP per attempt keeps the block out of the way. The ratio of medians
// is coarse on purpose: it catches a missing dummy verification, not noise.
func TestLoginTimingIsAligned(t *testing.T) {
	if testing.Short() {
		t.Skip("timing test skipped in -short")
	}
	store := authtest.NewMemStore()
	svc, err := auth.New(auth.Config{Store: store, Secret: secret,
		Hasher: auth.NewArgon2(auth.Argon2Params{Memory: 8 * 1024, Iterations: 2, Parallelism: 1, SaltLen: 16, KeyLen: 32})})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := svc.CreateUser(ctx, "alice", goodPW, auth.RoleUser); err != nil {
		t.Fatal(err)
	}
	// Interleaved so background load hits both series equally; a real leak
	// (no argon2 for unknown logins) fails every attempt, noise does not.
	const n, attempts = 50, 3
	one := func(login string, i int) time.Duration {
		start := time.Now()
		_, _ = svc.Login(ctx, login, "wrong password!!", fmt.Sprintf("198.51.100.%d", i%250+1), ua)
		return time.Since(start)
	}
	var wrong, unknown time.Duration
	for a := range attempts {
		ws, us := make([]time.Duration, n), make([]time.Duration, n)
		for i := range n {
			ws[i] = one("alice", a*n+i)
			us[i] = one("nobody", a*n+i)
		}
		slices.Sort(ws)
		slices.Sort(us)
		wrong, unknown = ws[n/2], us[n/2]
		if float64(max(wrong, unknown))/float64(min(wrong, unknown)) < 1.5 {
			return
		}
	}
	t.Fatalf("median wrong password %v, unknown login %v: ratio >= 1.5 in %d attempts", wrong, unknown, attempts)
}

func TestParallelFailuresAllCount(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)
	n := auth.MaxFailures - 1
	var wg sync.WaitGroup
	for range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = e.login("alice", "wrong password!!", ip1)
		}()
	}
	wg.Wait()
	a, err := e.store.Attempt(context.Background(), "alice", ip1)
	if err != nil {
		t.Fatal(err)
	}
	if a.FailedCount != n {
		t.Fatalf("failed_count = %d after %d parallel failures, want %d", a.FailedCount, n, n)
	}
	_, _ = e.login("alice", "wrong password!!", ip1)
	var blocked *auth.BlockedError
	if _, err := e.login("alice", goodPW, ip1); !errors.As(err, &blocked) {
		t.Fatalf("the failure after %d parallel ones must block: %v", n, err)
	}
}

func TestIPv6AttemptsAreKeyedByNetwork(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)
	// a client owns the whole /64: changing the low bits must not reset the counter
	for i := range auth.MaxFailures {
		_, _ = e.login("alice", "wrong password!!", fmt.Sprintf("2001:db8:1:2::%x", i+1))
	}
	var blocked *auth.BlockedError
	if _, err := e.login("alice", goodPW, "2001:db8:1:2:ffff::1"); !errors.As(err, &blocked) {
		t.Fatalf("another address in the same /64: err = %v, want *BlockedError", err)
	}
	if _, err := e.login("alice", goodPW, "2001:db8:1:3::1"); err != nil {
		t.Fatalf("another /64 is blocked too: %v", err)
	}
	if a, _ := e.store.Attempt(context.Background(), "alice", "2001:db8:1:2::/64"); a.Blocks != 1 {
		t.Fatalf("attempt key for the /64: %+v", a)
	}
}

func TestIPv4AttemptsAreKeyedByAddress(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)
	_, _ = e.login("alice", "wrong password!!", "::ffff:192.0.2.7")
	if a, _ := e.store.Attempt(context.Background(), "alice", "192.0.2.7"); a.FailedCount != 1 {
		t.Fatalf("an IPv4-mapped address must count as the IPv4 one: %+v", a)
	}
}

func TestBusyHasherIsNotAFailure(t *testing.T) {
	e := newEnv(t)
	e.user(t, "alice", auth.RoleUser)
	e.hasher.Busy.Store(true)
	if _, err := e.login("alice", "wrong password!!", ip1); !errors.Is(err, auth.ErrBusy) {
		t.Fatalf("login with a busy hasher: err = %v, want ErrBusy", err)
	}
	if a, _ := e.store.Attempt(context.Background(), "alice", ip1); a.FailedCount != 0 {
		t.Fatalf("a busy refusal counted as a failure: %+v", a)
	}
	e.hasher.Busy.Store(false)
	if _, err := e.login("alice", goodPW, ip1); err != nil {
		t.Fatal(err)
	}
}

// busyFirstHasher refuses the first Hash with ErrBusy and records what Verify got.
type busyFirstHasher struct {
	authtest.Hasher
	mu       sync.Mutex
	hashes   int
	verified []string
}

func (h *busyFirstHasher) Hash(pw string) (string, error) {
	h.mu.Lock()
	h.hashes++
	first := h.hashes == 1
	h.mu.Unlock()
	if first {
		return "", auth.ErrBusy
	}
	return h.Hasher.Hash(pw)
}

func (h *busyFirstHasher) Verify(encoded, pw string) (bool, error) {
	h.mu.Lock()
	h.verified = append(h.verified, encoded)
	h.mu.Unlock()
	return h.Hasher.Verify(encoded, pw)
}

func TestDummyHashRetriesAfterBusy(t *testing.T) {
	h := &busyFirstHasher{}
	svc, err := auth.New(auth.Config{Store: authtest.NewMemStore(), Hasher: h, Secret: secret})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	_, _ = svc.Login(ctx, "ghost", "wrong password!!", ip1, ua)
	h.mu.Lock()
	h.verified = nil
	h.mu.Unlock()
	if _, err := svc.Login(ctx, "ghost2", "wrong password!!", ip1, ua); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatalf("unknown login: err = %v, want ErrInvalidCredentials", err)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.verified) != 1 || !strings.HasPrefix(h.verified[0], "fake$") {
		t.Fatalf("unknown login after a busy dummy hash verified %q; want one real hash, or its time gives the login away", h.verified)
	}
}
