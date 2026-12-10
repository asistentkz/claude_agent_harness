package migrations

import (
	"io/fs"
	"regexp"
	"strings"
	"testing"
)

var name = regexp.MustCompile(`^\d{14}_[a-z0-9_]+\.sql$`)

func files(t *testing.T) map[string]string {
	t.Helper()
	paths, err := fs.Glob(FS, "*.sql")
	if err != nil || len(paths) == 0 {
		t.Fatalf("no embedded migrations: %v", err)
	}
	out := map[string]string{}
	for _, p := range paths {
		b, err := fs.ReadFile(FS, p)
		if err != nil {
			t.Fatal(err)
		}
		out[p] = string(b)
	}
	return out
}

func TestMigrationFilesAreNamedByTimeAndReversible(t *testing.T) {
	for p, sql := range files(t) {
		if !name.MatchString(p) {
			t.Errorf("%s: want <yyyymmddhhmmss>_<name>.sql", p)
		}
		if !strings.Contains(sql, "-- +goose Up") || !strings.Contains(sql, "-- +goose Down") {
			t.Errorf("%s: needs both -- +goose Up and -- +goose Down", p)
		}
	}
}

func TestAuthTablesExist(t *testing.T) {
	all := strings.ToLower(strings.Join(func() []string {
		var s []string
		for _, sql := range files(t) {
			s = append(s, sql)
		}
		return s
	}(), "\n"))
	for _, table := range []string{"users", "sessions", "login_attempts", "auth_tokens"} {
		if !regexp.MustCompile(`create table (if not exists )?` + table + `\b`).MatchString(all) {
			t.Errorf("no migration creates table %s (guides/auth.md, section 2)", table)
		}
	}
}
