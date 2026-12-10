// Package config reads the service settings from the environment and refuses
// combinations that are unsafe in production.
package config

import (
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

const (
	EnvDev  = "dev"
	EnvTest = "test"
	EnvProd = "prod"

	// Loopback by default: only the reverse proxy on the same machine reaches
	// the service. In Docker the port is published on 127.0.0.1 only (see
	// Dockerfile).
	defaultListenAddr   = "127.0.0.1:8080"
	defaultInternalAddr = "127.0.0.1:9090"
	defaultPublicURL    = "http://localhost:8080"
	defaultDBMaxConns   = 25

	// MinSessionSecret matches what auth.New accepts: an HMAC key shorter
	// than the hash output weakens the signature.
	MinSessionSecret = 32
)

// defaultTrustedProxies covers a reverse proxy on the same machine.
var defaultTrustedProxies = []string{"127.0.0.1/32", "::1/128"}

// ErrConfig marks every refusal caused by settings; main exits with code 2 on it.
var ErrConfig = errors.New("config error")

type configError struct{ msg string }

func (e configError) Error() string        { return e.msg }
func (e configError) Is(target error) bool { return target == ErrConfig }

func refuse(format string, args ...any) error {
	return configError{msg: fmt.Sprintf(format, args...)}
}

type Config struct {
	// Env is required: "prod" on the production host, "dev" or "test"
	// elsewhere. A missing value is refused, never taken for a test host.
	Env string

	// ListenAddr serves the pages and the API; InternalAddr serves /readyz
	// and /metrics, which must not be reachable from outside.
	ListenAddr   string
	InternalAddr string

	// PublicURL is the address people open: invite links are built from it.
	PublicURL string

	// DatabaseURL is required unless NoDatabase is set explicitly: a
	// forgotten variable must stop the start, not run a service without data.
	DatabaseURL string
	NoDatabase  bool
	DBMaxConns  int32

	// SessionSecret signs the pre-session CSRF cookie. Never printed.
	SessionSecret string

	// TrustedProxies are the only peers whose X-Forwarded-For is believed.
	TrustedProxies []netip.Prefix
}

// Load builds the config from getenv (os.Getenv in main, a map in tests).
func Load(getenv func(string) string) (Config, error) {
	c := Config{
		Env:           strings.ToLower(strings.TrimSpace(getenv("APP_ENV"))),
		ListenAddr:    firstNonEmpty(getenv("LISTEN_ADDR"), defaultListenAddr),
		InternalAddr:  firstNonEmpty(getenv("INTERNAL_ADDR"), defaultInternalAddr),
		DatabaseURL:   strings.TrimSpace(getenv("DATABASE_URL")),
		SessionSecret: strings.TrimSpace(getenv("SESSION_SECRET")),
		DBMaxConns:    defaultDBMaxConns,
	}

	switch c.Env {
	case EnvDev, EnvTest, EnvProd:
	case "":
		return Config{}, refuse("APP_ENV is not set: prod on the production host, dev or test elsewhere")
	default:
		return Config{}, refuse("APP_ENV: want dev, test or prod, got %q", c.Env)
	}

	publicURL, err := normalizePublicURL(firstNonEmpty(getenv("PUBLIC_URL"), defaultPublicURL))
	if err != nil {
		return Config{}, err
	}
	c.PublicURL = publicURL

	switch v := strings.ToLower(strings.TrimSpace(getenv("NO_DATABASE"))); v {
	case "", "false", "0":
	case "true", "1":
		c.NoDatabase = true
	default:
		return Config{}, refuse("NO_DATABASE: want true or false, got %q", v)
	}

	if v := strings.TrimSpace(getenv("DB_MAX_CONNS")); v != "" {
		n, err := strconv.ParseInt(v, 10, 32)
		if err != nil || n < 1 {
			return Config{}, refuse("DB_MAX_CONNS: want a positive number, got %q", v)
		}
		c.DBMaxConns = int32(n)
	}

	proxies := defaultTrustedProxies
	if v := getenv("TRUSTED_PROXIES"); v != "" {
		proxies = strings.Split(v, ",")
	}
	for _, p := range proxies {
		prefix, err := netip.ParsePrefix(strings.TrimSpace(p))
		if err != nil {
			return Config{}, refuse("TRUSTED_PROXIES: %q is not a CIDR (want e.g. 127.0.0.1/32)", strings.TrimSpace(p))
		}
		c.TrustedProxies = append(c.TrustedProxies, prefix)
	}

	return c, c.validate()
}

func (c Config) validate() error {
	switch {
	case c.DatabaseURL == "" && !c.NoDatabase:
		return refuse("DATABASE_URL is not set: run init-env, or set NO_DATABASE=true if the product keeps no data of its own")
	case c.DatabaseURL != "" && c.NoDatabase:
		return refuse("DATABASE_URL and NO_DATABASE=true are both set: pick one")
	}

	// The value itself never goes into the message: it is a secret.
	if c.SessionSecret != "" && len(c.SessionSecret) < MinSessionSecret {
		return refuse("SESSION_SECRET is shorter than %d characters: generate a new one with init-env", MinSessionSecret)
	}
	if c.Env == EnvProd && !c.NoDatabase && c.SessionSecret == "" {
		return refuse("SESSION_SECRET is not set: required with APP_ENV=prod and a database (sign-in cookies are signed with it)")
	}
	return nil
}

// SecureCookies says whether cookies carry Secure. Only dev over plain http
// goes without: everywhere else the browser must never send them unencrypted.
func (c Config) SecureCookies() bool {
	return c.Env != EnvDev || strings.HasPrefix(c.PublicURL, "https://")
}

// DownMigrationAllowed: rolling back drops tables with data.
func (c Config) DownMigrationAllowed() bool {
	return c.Env == EnvDev || c.Env == EnvTest
}

// normalizePublicURL keeps scheme and host: "https://app.example.com/" ->
// "https://app.example.com". A path is refused: links built from it would
// miss the routes.
func normalizePublicURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", refuse("PUBLIC_URL: want http:// or https:// with a host, got %q", raw)
	}
	if strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return "", refuse("PUBLIC_URL: scheme and host only, without path or query, got %q", raw)
	}
	return u.Scheme + "://" + strings.ToLower(u.Host), nil
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v = strings.TrimSpace(v); v != "" {
			return v
		}
	}
	return ""
}
