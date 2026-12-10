package config

import (
	"bufio"
	"errors"
	"io/fs"
	"os"
	"strings"
)

// WithEnvFiles returns a getenv that falls back to the files in paths, every
// one that exists, earlier first; an empty value counts as missing. The
// process environment always wins: on a server the variables come from the
// unit file or the container, and a stray .env never overrides them.
//
// init-env writes .env in the project root and the server runs from
// backend/, so main passes ".env" and "../.env": a backend/.env copied from
// .env.example does not hide the root one.
func WithEnvFiles(getenv func(string) string, paths ...string) (func(string) string, error) {
	var files []map[string]string
	for _, p := range paths {
		vals, err := readEnvFile(p)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		files = append(files, vals)
	}
	return func(k string) string {
		if v := getenv(k); v != "" {
			return v
		}
		for _, f := range files {
			if v := f[k]; v != "" {
				return v
			}
		}
		return ""
	}, nil
}

func readEnvFile(path string) (map[string]string, error) {
	f, err := os.Open(path) //nolint:gosec // the paths are fixed by main, not taken from input
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()

	vals := map[string]string{}
	sc := bufio.NewScanner(f)
	for n := 1; sc.Scan(); n++ {
		line := sc.Text()
		if n == 1 {
			// A byte order mark from a Windows editor would hide the first key.
			line = strings.TrimPrefix(line, string(rune(0xFEFF)))
		}
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			// The line is not printed: it may hold a secret.
			return nil, refuse("%s:%d: want KEY=value", path, n)
		}
		v = strings.TrimSpace(v)
		if len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1]
		}
		vals[strings.TrimSpace(k)] = v
	}
	return vals, sc.Err()
}
