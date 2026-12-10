package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"strings"
	"testing"

	"product/internal/auth"
	"product/internal/auth/authtest"
	"product/internal/config"
	"product/internal/db"
	"product/internal/server"
)

const (
	secret      = "0123456789abcdef0123456789abcdef"
	goodPW      = "correct horse battery"
	unreachable = "postgres://app:hunter2@127.0.0.1:1/app?connect_timeout=1"
)

func baseConfig() config.Config {
	return config.Config{
		Env:            config.EnvDev,
		ListenAddr:     "127.0.0.1:0",
		InternalAddr:   "127.0.0.1:0",
		PublicURL:      "http://localhost:8080",
		SessionSecret:  secret,
		DBMaxConns:     2,
		TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")},
	}
}

// nilFields lists nil pointer, func, map and interface fields (a nil pointer
// inside an interface counts: it fails only on the first call).
func nilFields(v any) []string {
	var out []string
	rv := reflect.ValueOf(v)
	for i := 0; i < rv.NumField(); i++ {
		f, name := rv.Field(i), rv.Type().Field(i).Name
		switch f.Kind() {
		case reflect.Interface:
			if f.IsNil() || (f.Elem().Kind() == reflect.Pointer && f.Elem().IsNil()) {
				out = append(out, name)
			}
		case reflect.Pointer, reflect.Func, reflect.Map:
			if f.IsNil() {
				out = append(out, name)
			}
		}
	}
	return out
}

func TestBuildDepsWithoutDatabase(t *testing.T) {
	cfg := baseConfig()
	cfg.NoDatabase = true
	deps, err := buildDeps(cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range nilFields(deps) {
		if name != "Auth" {
			t.Errorf("%s is nil after wiring", name)
		}
	}
	if deps.Auth != nil {
		t.Error("Auth wired without a database")
	}
}

func TestBuildDepsWithDatabase(t *testing.T) {
	cfg := baseConfig()
	cfg.DatabaseURL = unreachable
	pool, err := db.Open(context.Background(), cfg.DatabaseURL, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	deps, err := buildDeps(cfg, pool)
	if err != nil {
		t.Fatal(err)
	}
	if names := nilFields(deps); len(names) != 0 {
		t.Fatalf("nil after wiring: %v", names)
	}
	if len(deps.Checks) == 0 {
		t.Fatal("no readiness check for the database")
	}

	// The database is configured but not there: readiness must say so.
	rec := httptest.NewRecorder()
	server.InternalRouter(deps).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("/readyz with an unreachable database: status = %d, want 503", rec.Code)
	}
}

func TestBuildDepsRefusesMissingSecretWithDatabase(t *testing.T) {
	cfg := baseConfig()
	cfg.DatabaseURL, cfg.SessionSecret = unreachable, ""
	cfg.Env = config.EnvProd
	pool, err := db.Open(context.Background(), cfg.DatabaseURL, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := buildDeps(cfg, pool); err == nil {
		t.Fatal("auth wired in prod without SESSION_SECRET")
	}
}

func TestMigrateDownRefusedOutsideDevAndTest(t *testing.T) {
	if err := migrateAllowed("down", config.EnvProd); err == nil {
		t.Fatal("migrate down allowed in prod")
	}
	for _, env := range []string{"dev", "test"} {
		if err := migrateAllowed("down", env); err != nil {
			t.Fatalf("migrate down refused on %s: %v", env, err)
		}
	}
	for _, env := range []string{"", "production", "Prod "} {
		if err := migrateAllowed("down", env); err == nil {
			t.Fatalf("migrate down allowed with APP_ENV=%q", env)
		}
	}
	for _, cmd := range []string{"up", "status"} {
		if err := migrateAllowed(cmd, config.EnvProd); err != nil {
			t.Fatalf("migrate %s refused: %v", cmd, err)
		}
	}
	if err := migrateAllowed("drop", "dev"); err == nil {
		t.Fatal("unknown command allowed")
	}
}

func getenv(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestRunRejectsUnknownCommands(t *testing.T) {
	env := getenv(map[string]string{"APP_ENV": "dev", "NO_DATABASE": "true"})
	for _, args := range [][]string{
		{"launch"},
		{"admin"},
		{"admin", "second"},
		{"user"},
		{"user", "delete"},
		{"migrate"},
		{"migrate", "drop"},
		{"register"},
	} {
		var out bytes.Buffer
		err := run(context.Background(), args, env, &out)
		if err == nil {
			t.Errorf("run %v accepted", args)
			continue
		}
		if exitCode(err) == 0 {
			t.Errorf("run %v: exit code 0 on error", args)
		}
	}
}

func TestStrictConfigExitsWithCode2(t *testing.T) {
	for _, tc := range []struct {
		env  map[string]string
		want string
	}{
		{map[string]string{}, "APP_ENV"},
		{map[string]string{"APP_ENV": "dev"}, "DATABASE_URL"},
	} {
		err := run(context.Background(), []string{"serve"}, getenv(tc.env), &bytes.Buffer{})
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("env %v: err = %v, want mentioning %s", tc.env, err, tc.want)
		}
		if got := exitCode(err); got != 2 {
			t.Fatalf("env %v: exit code %d, want 2", tc.env, got)
		}
	}
	if exitCode(nil) != 0 {
		t.Fatal("exitCode(nil) != 0")
	}
}

func TestProdRefusalsComeBeforeTheDatabase(t *testing.T) {
	env := getenv(map[string]string{"APP_ENV": "prod", "DATABASE_URL": unreachable, "SESSION_SECRET": secret})
	for _, args := range [][]string{{"migrate", "down"}, {"user", "create-qa"}} {
		err := run(context.Background(), args, env, &bytes.Buffer{})
		if err == nil || !strings.Contains(err.Error(), "APP_ENV") {
			t.Errorf("run %v in prod: err = %v, want a refusal naming APP_ENV", args, err)
		}
		if err != nil && strings.Contains(err.Error(), "hunter2") {
			t.Errorf("run %v: error prints the database password", args)
		}
	}
}

func TestCreateQARefusesARemoteDatabase(t *testing.T) {
	remote := "postgres://app:hunter2@192.0.2.10:5432/app?connect_timeout=1"
	env := getenv(map[string]string{"APP_ENV": "dev", "DATABASE_URL": remote, "SESSION_SECRET": secret})
	err := run(context.Background(), []string{"user", "create-qa"}, env, &bytes.Buffer{})
	if err == nil || !strings.Contains(err.Error(), "--allow-remote-db") {
		t.Fatalf("create-qa with a remote database: err = %v, want a refusal naming --allow-remote-db", err)
	}
	if strings.Contains(err.Error(), "hunter2") {
		t.Fatal("the refusal prints the database password")
	}
	// with the flag the refusal is gone: the run goes on to connect (TEST-NET address, fails within the timeout)
	err = run(context.Background(), []string{"user", "create-qa", "--allow-remote-db"}, env, &bytes.Buffer{})
	if err != nil && strings.Contains(err.Error(), "--allow-remote-db") {
		t.Fatalf("--allow-remote-db did not lift the refusal: %v", err)
	}
	if err := run(context.Background(), []string{"user", "create-qa", "--other"}, env, &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "usage") {
		t.Fatalf("unknown flag: err = %v, want usage", err)
	}
}

func TestQADatabaseAllowedOnlyLocal(t *testing.T) {
	for url, want := range map[string]bool{
		"postgres://app:x@localhost:5432/app":           true,
		"postgres://app:x@127.0.0.1:5432/app":           true,
		"postgres://app:x@[::1]:5432/app":               true,
		"host=/var/run/postgresql dbname=app user=app":  true,
		"postgres://app:x@db.example.com:5432/app":      false,
		"postgres://app:x@198.51.100.5:5432/app":        false,
		"postgres://app:x@localhost,db.example.com/app": false,
	} {
		if got := qaDatabaseAllowed(url, false) == nil; got != want {
			t.Errorf("%s: allowed = %v, want %v", url, got, want)
		}
		if qaDatabaseAllowed(url, true) != nil {
			t.Errorf("%s: --allow-remote-db must allow", url)
		}
	}
}

func TestAdminFirstNeedsLoginAndDatabase(t *testing.T) {
	err := run(context.Background(), []string{"admin", "first"}, getenv(map[string]string{"APP_ENV": "dev", "NO_DATABASE": "true"}), &bytes.Buffer{})
	if err == nil || !strings.Contains(err.Error(), "--login") {
		t.Fatalf("admin first without --login: err = %v", err)
	}
	err = run(context.Background(), []string{"admin", "first", "--login", "boss"}, getenv(map[string]string{"APP_ENV": "dev", "NO_DATABASE": "true"}), &bytes.Buffer{})
	if err == nil || !strings.Contains(err.Error(), "DATABASE_URL") {
		t.Fatalf("admin first without a database: err = %v", err)
	}
}

type cliEnv struct {
	store *authtest.MemStore
	svc   *auth.Service
	dir   string
	out   *bytes.Buffer
}

func newCLI(t *testing.T, env string) (cli, cliEnv) {
	t.Helper()
	e := cliEnv{store: authtest.NewMemStore(), dir: filepath.Join(t.TempDir(), "secrets"), out: &bytes.Buffer{}}
	svc, err := auth.New(auth.Config{Store: e.store, Hasher: &authtest.Hasher{}, Secret: []byte(secret)})
	if err != nil {
		t.Fatal(err)
	}
	e.svc = svc
	return cli{Env: env, Auth: svc, SecretsDir: e.dir, BaseURL: "https://app.example.com", Out: e.out}, e
}

func checkPrivate(t *testing.T, path string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		return
	}
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("%s mode %v, want 0600", path, fi.Mode().Perm())
	}
}

var inviteLink = regexp.MustCompile(`https://app\.example\.com/invite/([A-Za-z0-9_-]{43,})`)

func TestAdminFirstWritesLinkToFileNotStdout(t *testing.T) {
	c, e := newCLI(t, config.EnvDev)
	ctx := context.Background()
	if err := c.adminFirst(ctx, []string{"--login", " Boss@Example.com "}); err != nil {
		t.Fatal(err)
	}

	path := filepath.Join(e.dir, "first-admin.txt")
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("link file: %v", err)
	}
	checkPrivate(t, path)
	m := inviteLink.FindStringSubmatch(string(b))
	if m == nil {
		t.Fatalf("file holds no invite link: %q", b)
	}
	token := m[1]

	if out := e.out.String(); strings.Contains(out, token) || strings.Contains(out, "/invite/") {
		t.Fatalf("stdout shows the link: %q", out)
	} else if !strings.Contains(out, "first-admin.txt") {
		t.Fatalf("stdout does not name the file: %q", out)
	}

	us := e.store.Users()
	if len(us) != 1 || us[0].Login != "boss@example.com" || us[0].Role != auth.RoleAdmin {
		t.Fatalf("users = %+v", us)
	}
	if err := e.svc.SetPasswordWithToken(ctx, token, goodPW); err != nil {
		t.Fatalf("link from the file does not work: %v", err)
	}
	if err := c.adminFirst(ctx, []string{"--login", "intruder"}); err == nil {
		t.Fatal("second first admin created while an admin exists")
	}
}

func TestAdminFirstRequiresLogin(t *testing.T) {
	c, _ := newCLI(t, config.EnvDev)
	if err := c.adminFirst(context.Background(), nil); err == nil {
		t.Fatal("admin first without --login accepted")
	}
}

func TestCreateQAOnlyInDevAndTest(t *testing.T) {
	for _, env := range []string{config.EnvDev, config.EnvTest} {
		t.Run(env, func(t *testing.T) {
			c, e := newCLI(t, env)
			ctx := context.Background()
			if err := c.createQA(ctx); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(e.dir, "qa-user.json")
			b, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			checkPrivate(t, path)
			var cred struct{ Login, Password string }
			if err := json.Unmarshal(b, &cred); err != nil || cred.Login == "" || len([]rune(cred.Password)) < auth.MinPassword {
				t.Fatalf("qa-user.json = %s (%v)", b, err)
			}
			if out := e.out.String(); strings.Contains(out, cred.Password) || !strings.Contains(out, "qa-user.json") {
				t.Fatalf("stdout: %q", out)
			}
			if _, err := e.svc.Login(ctx, cred.Login, cred.Password, "192.0.2.1", "qa"); err != nil {
				t.Fatalf("qa credentials do not work: %v", err)
			}
			u, _ := e.store.UserByLogin(ctx, auth.NormalizeLogin(cred.Login))
			if u.Role != auth.RoleUser {
				t.Fatalf("qa user role = %q, want user", u.Role)
			}

			if err := c.createQA(ctx); err != nil {
				t.Fatalf("second create-qa: %v", err)
			}
			b, _ = os.ReadFile(path)
			_ = json.Unmarshal(b, &cred)
			if _, err := e.svc.Login(ctx, cred.Login, cred.Password, "192.0.2.2", "qa"); err != nil {
				t.Fatalf("rewritten qa credentials do not work: %v", err)
			}
		})
	}
}

func TestCreateQARefusedInProd(t *testing.T) {
	c, e := newCLI(t, config.EnvProd)
	err := c.createQA(context.Background())
	if err == nil || !strings.Contains(err.Error(), "APP_ENV") {
		t.Fatalf("create-qa in prod: err = %v", err)
	}
	if len(e.store.Users()) != 0 {
		t.Fatal("a user was created in prod")
	}
	if _, err := os.Stat(filepath.Join(e.dir, "qa-user.json")); !os.IsNotExist(err) {
		t.Fatal("qa-user.json written in prod")
	}
}
