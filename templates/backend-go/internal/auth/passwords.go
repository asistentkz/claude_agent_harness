package auth

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// commonPasswords are frequent choices that pass the length rule. Shorter
// ones are refused by length already.
var commonPasswords = map[string]bool{}

func init() {
	for _, p := range []string{
		"password1234", "password12345", "password123!", "passwordpassword", "password1password",
		"123456789012", "1234567890123", "12345678901234", "123456123456", "123123123123",
		"111111111111", "000000000000", "121212121212", "987654321098", "123456654321",
		"qwertyuiop12", "qwertyuiopas", "qwerty123456", "qwertyqwerty", "1q2w3e4r5t6y",
		"1qaz2wsx3edc", "zaq12wsxcde3", "qazwsxedcrfv", "asdfghjkl123", "zxcvbnm12345",
		"abcdefghijkl", "abc123abc123", "aaaaaaaaaaaa", "iloveyou1234", "letmein12345",
		"welcome12345", "changeme1234", "adminadmin12", "administrator", "administrator1",
		"masterpassword", "trustno1trustno1", "monkey123456", "dragon123456", "football1234",
		"baseball1234", "sunshine1234", "princess1234", "superman1234", "starwars1234",
		"computer1234", "internet1234", "secret123456", "default12345", "testtesttest",
		"йцукенгшщзхъ", "пароль123456", "парольпароль", "qwertyйцукен",
	} {
		commonPasswords[p] = true
	}
}

// CheckPassword applies the guide's policy: 12 to 128 characters, no
// composition rules, not a frequent password, not the login itself.
func (s *Service) CheckPassword(login, password string) error {
	n := utf8.RuneCountInString(password)
	switch {
	case n < MinPassword || n > MaxPassword:
		return fmt.Errorf("%w: must be %d to %d characters", ErrWeakPassword, MinPassword, MaxPassword)
	case commonPasswords[strings.ToLower(password)] || oneRune(password):
		return fmt.Errorf("%w: too common", ErrWeakPassword)
	case login != "" && NormalizeLogin(password) == NormalizeLogin(login):
		return fmt.Errorf("%w: equals the login", ErrWeakPassword)
	}
	return nil
}

func oneRune(s string) bool {
	first, _ := utf8.DecodeRuneInString(s)
	for _, r := range s {
		if r != first {
			return false
		}
	}
	return true
}
