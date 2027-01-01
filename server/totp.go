package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
)

// codePeriod is how many seconds a code of an authenticator app lasts.
const codePeriod = 30

// totpCode is TOTP (RFC 6238) as every app does it: six digits of HMAC-SHA1.
func totpCode(secret []byte, step int64) string {
	m := hmac.New(sha1.New, secret)
	m.Write(binary.BigEndian.AppendUint64(nil, uint64(step)))
	h := m.Sum(nil)
	n := binary.BigEndian.Uint32(h[h[19]&15:]) & 0x7fffffff
	return fmt.Sprintf("%06d", n%1_000_000)
}

// checkCode is the second step after a good password, for an account that has one: the code of
// its app or a recovery code, each good once. It is turned on by the servers in Rust.
func (s *Server) checkCode(ctx context.Context, uid, given string) error {
	u, err := s.db.get(ctx, "users", uid) // again: signing in does not give hidden fields
	if err != nil {
		return err
	}
	if u["totp"] == nil || u["totp"] == "" {
		return nil
	}
	if strings.TrimSpace(given) == "" {
		return refuse(http.StatusPreconditionRequired, "enter the code of your authenticator app")
	}
	wrong := refuse(http.StatusUnauthorized, "wrong code, or one already used")
	f, ok := u["totp"].(row)
	if !ok {
		return wrong // damaged: it must not open the account
	}
	given = strings.ToLower(strings.NewReplacer(" ", "", "-", "").Replace(given))
	last, _ := f["step"].(float64)
	secret, err := hex.DecodeString(s.vault.open(str(f, "secret")))
	good := false
	now := time.Now().Unix() / codePeriod
	for step := now - 1; step <= now+1 && err == nil && len(secret) > 0; step++ {
		if step > int64(last) && totpCode(secret, step) == given {
			f["step"], good = step, true
			break
		}
	}
	if left, _ := f["recovery"].([]any); !good {
		at := slices.Index(left, any(sha256Hex(given)))
		if at < 0 {
			return wrong
		}
		f["recovery"] = slices.Delete(left, at, at+1)
	}
	_, err = s.db.update(ctx, "users", uid, row{"totp": f})
	return err
}
