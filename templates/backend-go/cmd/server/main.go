// Command server runs the product backend.
//
//	server [serve]                  run the HTTP servers (public and internal)
//	server migrate up|status        apply / show migrations
//	server migrate down             roll back one migration; only APP_ENV=dev or test
//	server admin first --login X    create the first admin; the link goes to secrets/first-admin.txt
//	server user create-qa           QA user for the screen tests; only APP_ENV=dev or test
//	                                and a database on this machine (--allow-remote-db to override)
//
// Settings come from the environment; .env in backend/ and in the project
// root fill what the environment lacks (see config.WithEnvFiles).
package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"product/internal/auth"
	"product/internal/background"
	"product/internal/config"
	"product/internal/db"
	"product/internal/httpx"
	"product/internal/server"
	"product/internal/web"
	"product/migrations"
	site "product/web"
)

const (
	// shutdownGrace is how long requests in flight may finish after SIGTERM.
	// Docker waits 10 s by default: run the container with --stop-timeout 30.
	shutdownGrace = 20 * time.Second

	// secretsDir is the project's secrets/ seen from backend/, where the
	// server runs. It is git-ignored and closed to the agent.
	secretsDir = "../secrets"

	lockAuthCleanup int64 = 1001
)

// errUsage marks a wrong command line; like a config error it exits with 2.
var errUsage = errors.New("usage")

func usage(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{errUsage}, args...)...)
}

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	getenv, err := config.WithEnvFiles(os.Getenv, ".env", "../.env")
	if err == nil {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		err = run(ctx, os.Args[1:], getenv, os.Stdout)
		stop()
	}
	if err != nil {
		slog.Error("exit", "err", err)
		os.Exit(exitCode(err))
	}
}

// exitCode: 2 for settings and command line (fix and rerun), 1 for the rest.
func exitCode(err error) int {
	switch {
	case err == nil:
		return 0
	case errors.Is(err, config.ErrConfig), errors.Is(err, errUsage):
		return 2
	default:
		return 1
	}
}

func run(ctx context.Context, args []string, getenv func(string) string, out io.Writer) error {
	cmd := "serve"
	if len(args) > 0 {
		cmd, args = args[0], args[1:]
	}
	switch cmd {
	case "serve":
		if len(args) > 0 {
			return usage("serve takes no arguments, got %q", args)
		}
		cfg, err := config.Load(getenv)
		if err != nil {
			return err
		}
		return serve(ctx, cfg)

	case "migrate":
		if len(args) != 1 {
			return usage("server migrate up|down|status")
		}
		// Before the database: a refused down must not even connect.
		if err := migrateAllowed(args[0], getenv("APP_ENV")); err != nil {
			return err
		}
		cfg, err := loadWithDatabase(getenv, "migrate")
		if err != nil {
			return err
		}
		return migrate(ctx, cfg, args[0], out)

	case "admin":
		if len(args) == 0 || args[0] != "first" {
			return usage("server admin first --login <login>")
		}
		if _, err := parseAdminFirst(args[1:]); err != nil {
			return err
		}
		cfg, err := loadWithDatabase(getenv, "admin first")
		if err != nil {
			return err
		}
		return withCLI(ctx, cfg, out, func(c cli) error { return c.adminFirst(ctx, args[1:]) })

	case "user":
		remoteOK := len(args) == 2 && args[1] == "--allow-remote-db"
		if len(args) == 0 || args[0] != "create-qa" || (len(args) > 1 && !remoteOK) {
			return usage("server user create-qa [--allow-remote-db]")
		}
		if err := qaAllowed(getenv("APP_ENV")); err != nil {
			return err
		}
		cfg, err := loadWithDatabase(getenv, "user create-qa")
		if err != nil {
			return err
		}
		// Before connecting: APP_ENV=dev with a production DATABASE_URL would
		// otherwise plant a QA user with a password in a file in production.
		if err := qaDatabaseAllowed(cfg.DatabaseURL, remoteOK); err != nil {
			return err
		}
		return withCLI(ctx, cfg, out, func(c cli) error { return c.createQA(ctx) })

	default:
		return usage("unknown command %q: want serve, migrate, admin first or user create-qa", cmd)
	}
}

func loadWithDatabase(getenv func(string) string, what string) (config.Config, error) {
	cfg, err := config.Load(getenv)
	if err != nil {
		return config.Config{}, err
	}
	if cfg.NoDatabase {
		return config.Config{}, fmt.Errorf("%w: %s needs a database: set DATABASE_URL instead of NO_DATABASE=true", config.ErrConfig, what)
	}
	return cfg, nil
}

func serve(ctx context.Context, cfg config.Config) error {
	var pool *pgxpool.Pool
	if !cfg.NoDatabase {
		var err error
		if pool, err = db.Open(ctx, cfg.DatabaseURL, cfg.DBMaxConns); err != nil {
			return err
		}
		defer pool.Close()
	}

	deps, err := buildDeps(cfg, pool)
	if err != nil {
		return err
	}
	slog.Info("starting", "env", cfg.Env, "listen", cfg.ListenAddr, "internal", cfg.InternalAddr,
		"db", pool != nil, "sign_in", deps.Auth != nil)

	ctx, stop := context.WithCancel(ctx)
	defer stop()
	var jobs background.Group
	jobs.Every(ctx, "limiter-sweep", 10*time.Minute, func(context.Context) error {
		deps.IPLimit.Sweep(30 * time.Minute)
		return nil
	})
	if pool != nil {
		store := auth.NewPGStore(pool)
		jobs.Every(ctx, "auth-cleanup", time.Hour, func(ctx context.Context) error {
			_, err := db.Exclusive(ctx, pool, lockAuthCleanup, func(ctx context.Context) error {
				return store.Cleanup(ctx, time.Now())
			})
			return err
		})
	}
	// Every table that grows needs a cleanup job like auth-cleanup from day one.

	err = server.Run(ctx, shutdownGrace,
		server.App{Addr: cfg.ListenAddr, Handler: server.Router(deps)},
		server.App{Addr: cfg.InternalAddr, Handler: server.InternalRouter(deps)},
	)
	stop()
	jobs.Wait()
	return err
}

// buildDeps is the whole wiring; its test fails on any nil dependency, which
// is how a missing piece reaches production unnoticed.
func buildDeps(cfg config.Config, pool *pgxpool.Pool) (server.Deps, error) {
	pages, err := web.New(site.FS)
	if err != nil {
		return server.Deps{}, err
	}
	d := server.Deps{
		Config: cfg,
		Pages:  pages,
		// Room for a whole office signing in from one address, while a
		// password guesser is slowed down on top of the per-login block.
		IPLimit: httpx.NewLimiter(30, 10, httpx.ByIP),
	}
	if pool == nil {
		return d, nil
	}
	d.Checks = append(d.Checks, httpx.Check{Name: "db", Run: db.Ping(pool)})
	svc, err := newAuth(cfg, pool)
	if err != nil {
		return server.Deps{}, err
	}
	d.Auth = svc
	return d, nil
}

func newAuth(cfg config.Config, pool *pgxpool.Pool) (*auth.Service, error) {
	secret := []byte(cfg.SessionSecret)
	if len(secret) == 0 {
		if cfg.Env == config.EnvProd {
			return nil, fmt.Errorf("%w: SESSION_SECRET is not set: required with APP_ENV=prod and a database", config.ErrConfig)
		}
		// Only pre-session CSRF cookies depend on it: a restart costs an
		// open sign-in form a reload, sessions in the database survive.
		secret = make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			return nil, err
		}
		slog.Warn("SESSION_SECRET is not set: using a random one for this process (dev and test only)")
	}
	return auth.New(auth.Config{Store: auth.NewPGStore(pool), Secure: cfg.SecureCookies(), Secret: secret})
}

// migrateAllowed: rolling back drops tables with data. Down needs an
// explicit dev or test: an empty or misspelt APP_ENV is refused.
func migrateAllowed(cmd, env string) error {
	switch cmd {
	case "up", "status":
		return nil
	case "down":
		if (config.Config{Env: strings.ToLower(strings.TrimSpace(env))}).DownMigrationAllowed() {
			return nil
		}
		return fmt.Errorf("migrate down needs APP_ENV=dev or test, got %q: it drops tables with data; on production write a new forward migration instead", env)
	default:
		return usage("unknown migrate command %q: want up, down or status", cmd)
	}
}

func migrate(ctx context.Context, cfg config.Config, cmd string, out io.Writer) error {
	pool, err := db.Open(ctx, cfg.DatabaseURL, 2)
	if err != nil {
		return err
	}
	defer pool.Close()
	sqlDB := stdlib.OpenDBFromPool(pool)
	defer func() { _ = sqlDB.Close() }()

	p, err := goose.NewProvider(goose.DialectPostgres, sqlDB, migrations.FS)
	if err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	switch cmd {
	case "up":
		res, err := p.Up(ctx)
		for _, r := range res {
			_, _ = fmt.Fprintln(out, r)
		}
		if err == nil && len(res) == 0 {
			_, _ = fmt.Fprintln(out, "migrate: nothing to apply")
		}
		return err
	case "down":
		res, err := p.Down(ctx)
		if res != nil {
			_, _ = fmt.Fprintln(out, res)
		}
		return err
	default:
		st, err := p.Status(ctx)
		for _, s := range st {
			_, _ = fmt.Fprintf(out, "%-10s %s\n", s.State, filepath.Base(s.Source.Path))
		}
		return err
	}
}

// cli holds the service commands. Secrets they produce (links, passwords)
// go only to files in SecretsDir with mode 0600; Out gets the path.
type cli struct {
	Env        string
	Auth       *auth.Service
	SecretsDir string
	BaseURL    string
	Out        io.Writer
}

func withCLI(ctx context.Context, cfg config.Config, out io.Writer, fn func(cli) error) error {
	pool, err := db.Open(ctx, cfg.DatabaseURL, 2)
	if err != nil {
		return err
	}
	defer pool.Close()
	svc, err := newAuth(cfg, pool)
	if err != nil {
		return err
	}
	return fn(cli{Env: cfg.Env, Auth: svc, SecretsDir: secretsDir, BaseURL: cfg.PublicURL, Out: out})
}

func parseAdminFirst(args []string) (string, error) {
	fs := flag.NewFlagSet("admin first", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	login := fs.String("login", "", "login of the first admin")
	if err := fs.Parse(args); err != nil {
		return "", usage("server admin first --login <login>: %v", err)
	}
	if fs.NArg() > 0 || strings.TrimSpace(*login) == "" {
		return "", usage("server admin first --login <login>: the login is required")
	}
	return *login, nil
}

func (c cli) adminFirst(ctx context.Context, args []string) error {
	login, err := parseAdminFirst(args)
	if err != nil {
		return err
	}
	// The folder first: an admin created with no place for the link could
	// never get it, and a second run is refused.
	if err := os.MkdirAll(c.SecretsDir, 0o700); err != nil {
		return err
	}
	tok, err := c.Auth.CreateFirstAdmin(ctx, login)
	if err != nil {
		return err
	}
	path, err := c.writeSecret("first-admin.txt", []byte(c.BaseURL+"/invite/"+tok+"\n"))
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(c.Out, "The first admin's sign-in link is in %s, valid for 7 days. Open the file, pass the link on, then delete the file.\n", path)
	return err
}

func qaAllowed(env string) error {
	switch strings.ToLower(strings.TrimSpace(env)) {
	case config.EnvDev, config.EnvTest:
		return nil
	}
	return fmt.Errorf("user create-qa needs APP_ENV=dev or test, got %q: a QA user with a password in a file has no place in production", env)
}

// qaDatabaseAllowed: the QA user goes only into a database on this machine
// (localhost, a loopback address or a unix socket) unless the human asked
// for another with --allow-remote-db. The error never shows the URL: it
// carries the password.
func qaDatabaseAllowed(databaseURL string, remoteOK bool) error {
	if remoteOK {
		return nil
	}
	pc, err := pgconn.ParseConfig(databaseURL)
	if err != nil {
		return fmt.Errorf("%w: user create-qa: DATABASE_URL does not parse", config.ErrConfig)
	}
	hosts := []string{pc.Host}
	for _, f := range pc.Fallbacks {
		hosts = append(hosts, f.Host)
	}
	for _, h := range hosts {
		if !loopbackHost(h) {
			return fmt.Errorf("%w: user create-qa: the database host %q is not this machine; "+
				"a QA user with a password in a file belongs only in a local database (add --allow-remote-db if this one really is a disposable test database)",
				config.ErrConfig, h)
		}
	}
	return nil
}

func loopbackHost(h string) bool {
	if strings.HasPrefix(h, "/") || strings.EqualFold(h, "localhost") {
		return true
	}
	ip, err := netip.ParseAddr(strings.Trim(h, "[]"))
	return err == nil && ip.Unmap().IsLoopback()
}

// createQA makes or refreshes the QA user and writes its credentials for the
// screen test driver. Rerunning sets a new password.
func (c cli) createQA(ctx context.Context) error {
	if err := qaAllowed(c.Env); err != nil {
		return err
	}
	if err := os.MkdirAll(c.SecretsDir, 0o700); err != nil {
		return err
	}
	const login = "qa-user"
	pw, err := randomPassword()
	if err != nil {
		return err
	}
	_, err = c.Auth.CreateUser(ctx, login, pw, auth.RoleUser)
	if errors.Is(err, auth.ErrExists) {
		err = c.resetQA(ctx, login, pw)
	}
	if err != nil {
		return err
	}
	b, err := json.Marshal(struct { //nolint:gosec // the password goes only to a 0600 file for the QA driver
		Login    string `json:"login"`
		Password string `json:"password"`
	}{login, pw})
	if err != nil {
		return err
	}
	path, err := c.writeSecret("qa-user.json", b)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(c.Out, "QA user credentials are in %s.\n", path)
	return err
}

func (c cli) resetQA(ctx context.Context, login, pw string) error {
	u, err := c.Auth.UserByLogin(ctx, login)
	if err != nil {
		return err
	}
	if u.Role != auth.RoleUser {
		return fmt.Errorf("user %q exists with role %q: create-qa only refreshes a plain user", login, u.Role)
	}
	tok, err := c.Auth.IssueReset(ctx, u.ID, 0)
	if err != nil {
		return err
	}
	return c.Auth.SetPasswordWithToken(ctx, tok, pw)
}

func randomPassword() (string, error) {
	b := make([]byte, 18)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// writeSecret replaces SecretsDir/name with data, readable by the owner only.
func (c cli) writeSecret(name string, data []byte) (string, error) {
	path := filepath.Join(c.SecretsDir, name)
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600) //nolint:gosec // fixed names under the secrets folder
	if err != nil {
		return "", err
	}
	// An existing file keeps its old mode on open; narrow it.
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		return "", err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return "", err
	}
	return path, f.Close()
}
