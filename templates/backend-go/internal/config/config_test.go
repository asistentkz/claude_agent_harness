package config

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// base fills what every case needs; a case overrides a key by setting it,
// even to "".
var base = map[string]string{"APP_ENV": "dev", "NO_DATABASE": "true"}

func env(m map[string]string) func(string) string {
	return func(k string) string {
		if v, ok := m[k]; ok {
			return v
		}
		return base[k]
	}
}

const secret32 = "0123456789abcdef0123456789abcdef"

func TestLoad(t *testing.T) {
	tests := []struct {
		name    string
		env     map[string]string
		wantErr string
		check   func(t *testing.T, c Config)
	}{
		{
			name:    "missing APP_ENV refuses to start",
			env:     map[string]string{"APP_ENV": ""},
			wantErr: "APP_ENV is not set",
		},
		{
			name:    "unknown APP_ENV refuses to start",
			env:     map[string]string{"APP_ENV": "production"},
			wantErr: "APP_ENV",
		},
		{
			name: "APP_ENV is case and space tolerant",
			env:  map[string]string{"APP_ENV": " Test "},
			check: func(t *testing.T, c Config) {
				if c.Env != EnvTest {
					t.Fatalf("Env = %q", c.Env)
				}
			},
		},
		{
			name:    "missing database refuses to start",
			env:     map[string]string{"NO_DATABASE": ""},
			wantErr: "DATABASE_URL is not set",
		},
		{
			name:    "database url and NO_DATABASE together are refused",
			env:     map[string]string{"DATABASE_URL": "postgres://localhost/db"},
			wantErr: "pick one",
		},
		{
			name: "database url without NO_DATABASE",
			env:  map[string]string{"NO_DATABASE": "", "DATABASE_URL": "postgres://localhost/db"},
			check: func(t *testing.T, c Config) {
				if c.NoDatabase || c.DatabaseURL != "postgres://localhost/db" {
					t.Fatalf("NoDatabase=%v DatabaseURL=%q", c.NoDatabase, c.DatabaseURL)
				}
			},
		},
		{
			name: "NO_DATABASE=1 runs without a database",
			env:  map[string]string{"NO_DATABASE": "1"},
			check: func(t *testing.T, c Config) {
				if !c.NoDatabase {
					t.Fatal("NoDatabase = false")
				}
			},
		},
		{
			name:    "NO_DATABASE with a value that is not a boolean",
			env:     map[string]string{"NO_DATABASE": "yes please"},
			wantErr: "NO_DATABASE",
		},
		{
			name: "pool size defaults to 25",
			check: func(t *testing.T, c Config) {
				if c.DBMaxConns != 25 {
					t.Fatalf("DBMaxConns = %d", c.DBMaxConns)
				}
			},
		},
		{
			name: "pool size is read",
			env:  map[string]string{"DB_MAX_CONNS": "7"},
			check: func(t *testing.T, c Config) {
				if c.DBMaxConns != 7 {
					t.Fatalf("DBMaxConns = %d", c.DBMaxConns)
				}
			},
		},
		{
			name:    "bad pool size",
			env:     map[string]string{"DB_MAX_CONNS": "0"},
			wantErr: "DB_MAX_CONNS",
		},
		{
			name: "service listens on loopback by default",
			check: func(t *testing.T, c Config) {
				if c.ListenAddr != "127.0.0.1:8080" || c.InternalAddr != "127.0.0.1:9090" {
					t.Fatalf("listen %q internal %q", c.ListenAddr, c.InternalAddr)
				}
			},
		},
		{
			name: "addresses are read",
			env:  map[string]string{"LISTEN_ADDR": ":8081", "INTERNAL_ADDR": "127.0.0.1:9191"},
			check: func(t *testing.T, c Config) {
				if c.ListenAddr != ":8081" || c.InternalAddr != "127.0.0.1:9191" {
					t.Fatalf("listen %q internal %q", c.ListenAddr, c.InternalAddr)
				}
			},
		},
		{
			name: "trusted proxies default to loopback",
			check: func(t *testing.T, c Config) {
				if len(c.TrustedProxies) != 2 {
					t.Fatalf("TrustedProxies = %v", c.TrustedProxies)
				}
			},
		},
		{
			name: "trusted proxies are read",
			env:  map[string]string{"TRUSTED_PROXIES": "127.0.0.1/32, 198.51.100.0/24"},
			check: func(t *testing.T, c Config) {
				if len(c.TrustedProxies) != 2 || c.TrustedProxies[1].String() != "198.51.100.0/24" {
					t.Fatalf("TrustedProxies = %v", c.TrustedProxies)
				}
			},
		},
		{
			name:    "bad trusted proxy",
			env:     map[string]string{"TRUSTED_PROXIES": "192.0.2.1"},
			wantErr: "TRUSTED_PROXIES",
		},
		{
			name: "public url defaults to the local address",
			check: func(t *testing.T, c Config) {
				if c.PublicURL != "http://localhost:8080" {
					t.Fatalf("PublicURL = %q", c.PublicURL)
				}
			},
		},
		{
			name: "public url loses the trailing slash",
			env:  map[string]string{"PUBLIC_URL": "https://app.example.com/"},
			check: func(t *testing.T, c Config) {
				if c.PublicURL != "https://app.example.com" {
					t.Fatalf("PublicURL = %q", c.PublicURL)
				}
			},
		},
		{
			name:    "public url without scheme is refused",
			env:     map[string]string{"PUBLIC_URL": "app.example.com"},
			wantErr: "PUBLIC_URL",
		},
		{
			name: "dev without SESSION_SECRET starts",
			env:  map[string]string{"NO_DATABASE": "", "DATABASE_URL": "postgres://localhost/db"},
		},
		{
			name:    "prod with a database needs SESSION_SECRET",
			env:     map[string]string{"APP_ENV": "prod", "NO_DATABASE": "", "DATABASE_URL": "postgres://localhost/db"},
			wantErr: "SESSION_SECRET",
		},
		{
			name: "prod with a database and SESSION_SECRET",
			env: map[string]string{"APP_ENV": "prod", "NO_DATABASE": "", "DATABASE_URL": "postgres://localhost/db",
				"SESSION_SECRET": secret32},
			check: func(t *testing.T, c Config) {
				if c.SessionSecret != secret32 {
					t.Fatal("SessionSecret not read")
				}
			},
		},
		{
			name:    "short SESSION_SECRET is refused",
			env:     map[string]string{"SESSION_SECRET": "tooshort"},
			wantErr: "SESSION_SECRET",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, err := Load(env(tt.env))
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want containing %q", err, tt.wantErr)
				}
				if !errors.Is(err, ErrConfig) {
					t.Fatalf("err = %v: config errors must match ErrConfig (exit code 2)", err)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected err: %v", err)
			}
			if tt.check != nil {
				tt.check(t, c)
			}
		})
	}
}

func TestSecretValueNeverInError(t *testing.T) {
	_, err := Load(env(map[string]string{"SESSION_SECRET": "hunter2-secret"}))
	if err == nil {
		t.Fatal("short secret accepted")
	}
	if strings.Contains(err.Error(), "hunter2-secret") {
		t.Fatalf("error prints the secret: %v", err)
	}
}

func TestSecureCookies(t *testing.T) {
	tests := []struct {
		env, url string
		want     bool
	}{
		{EnvDev, "http://localhost:8080", false},
		{EnvDev, "https://dev.example.com", true},
		{EnvTest, "http://localhost:8080", true},
		{EnvProd, "https://app.example.com", true},
	}
	for _, tt := range tests {
		c := Config{Env: tt.env, PublicURL: tt.url}
		if got := c.SecureCookies(); got != tt.want {
			t.Errorf("env %s url %s: SecureCookies = %v, want %v", tt.env, tt.url, got, tt.want)
		}
	}
}

func TestDownMigrationAllowed(t *testing.T) {
	for env, want := range map[string]bool{EnvDev: true, EnvTest: true, EnvProd: false} {
		if got := (Config{Env: env}).DownMigrationAllowed(); got != want {
			t.Errorf("env %s: DownMigrationAllowed = %v, want %v", env, got, want)
		}
	}
}

func TestEnvFileFillsOnlyWhatTheProcessLacks(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, ".env")
	content := "# comment\nexport DATABASE_URL=\"postgres://file\"\nAPP_ENV=dev\n\nLISTEN_ADDR='127.0.0.1:8081'\n"
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	process := map[string]string{"APP_ENV": "prod"}

	getenv, err := WithEnvFiles(func(k string) string { return process[k] }, filepath.Join(dir, "missing"), path)
	if err != nil {
		t.Fatal(err)
	}

	if got := getenv("APP_ENV"); got != "prod" {
		t.Fatalf("APP_ENV = %q: the process environment must win", got)
	}
	if got := getenv("DATABASE_URL"); got != "postgres://file" {
		t.Fatalf("DATABASE_URL = %q", got)
	}
	if got := getenv("LISTEN_ADDR"); got != "127.0.0.1:8081" {
		t.Fatalf("LISTEN_ADDR = %q", got)
	}
}

func TestEnvFileBadLineDoesNotLeakIt(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".env")
	if err := os.WriteFile(path, []byte("SECRETVALUE\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := WithEnvFiles(func(string) string { return "" }, path)
	if err == nil || strings.Contains(err.Error(), "SECRETVALUE") {
		t.Fatalf("err = %v", err)
	}
}

// backend/.env copied from .env.example must not hide the root .env.
func TestEnvFilesAreAllRead(t *testing.T) {
	dir := t.TempDir()
	backend, root := filepath.Join(dir, "backend.env"), filepath.Join(dir, "root.env")
	if err := os.WriteFile(backend, []byte("APP_ENV=dev\nDATABASE_URL=\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(root, []byte("APP_ENV=prod\nDATABASE_URL=postgres://root\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	getenv, err := WithEnvFiles(func(string) string { return "" }, backend, root)
	if err != nil {
		t.Fatal(err)
	}
	if got := getenv("APP_ENV"); got != "dev" {
		t.Fatalf("APP_ENV = %q: the first file wins", got)
	}
	if got := getenv("DATABASE_URL"); got != "postgres://root" {
		t.Fatalf("DATABASE_URL = %q: an empty value must not hide the other file", got)
	}
}

func TestEnvFileWithBOM(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".env")
	if err := os.WriteFile(path, []byte("\xef\xbb\xbfAPP_ENV=dev\r\nLISTEN_ADDR=127.0.0.1:8081\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	getenv, err := WithEnvFiles(func(string) string { return "" }, path)
	if err != nil {
		t.Fatal(err)
	}
	if got := getenv("APP_ENV"); got != "dev" {
		t.Fatalf("APP_ENV = %q", got)
	}
	if got := getenv("LISTEN_ADDR"); got != "127.0.0.1:8081" {
		t.Fatalf("LISTEN_ADDR = %q", got)
	}
}
