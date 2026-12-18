package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func randomHex(n int) string {
	b := make([]byte, n)
	rand.Read(b) // never fails: it ends the program instead
	return hex.EncodeToString(b)
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// sign is the hex HMAC-SHA256 of "ts\npayload", as agents and the servers in Rust make it.
func sign(key string, ts int64, payload string) string {
	m := hmac.New(sha256.New, []byte(key))
	m.Write([]byte(strconv.FormatInt(ts, 10) + "\n" + payload))
	return hex.EncodeToString(m.Sum(nil))
}

func verify(key string, ts int64, payload, sig string) bool {
	return hmac.Equal([]byte(sign(key, ts, payload)), []byte(strings.ToLower(sig)))
}

func parseKey(s string) (cipher.AEAD, error) {
	b, err := hex.DecodeString(strings.TrimSpace(s))
	if err != nil || len(b) != 32 {
		return nil, errors.New("not 64 hexadecimal characters")
	}
	block, err := aes.NewCipher(b)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

// vault seals the passwords the server must send to devices, so cannot hash: AES-256-GCM, with
// a key that never reaches the database. It is `secret.key` in the data folder (0600), made on
// first start. Sealed: `enc:` then hex of nonce, ciphertext and tag. A value without the prefix
// was saved before sealing existed, and reads as it is.
type vault struct{ key cipher.AEAD }

const (
	sealedPrefix = "enc:"
	// mask is what the browser gets for a saved secret, and sends back to keep it unchanged.
	mask = "********"
)

var vaultAAD = []byte("nyx-vault")

func openVault(dir string) (vault, error) {
	file := filepath.Join(dir, "secret.key")
	text, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			return vault{}, err
		}
		text = []byte(randomHex(32))
		err = writeNew(file, text)
	}
	if err != nil {
		return vault{}, err
	}
	key, err := parseKey(string(text))
	if err != nil {
		return vault{}, errors.New(file + " is " + err.Error())
	}
	return vault{key}, nil
}

// writeNew makes a private file, and never replaces one.
func writeNew(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	return errors.Join(err, f.Sync(), f.Close())
}

func (v vault) seal(plain string) string {
	if plain == "" || strings.HasPrefix(plain, sealedPrefix) {
		return plain
	}
	return sealedPrefix + hex.EncodeToString(v.key.Seal(nil, nil, []byte(plain), vaultAAD))
}

// open gives the plain value. One sealed with another key, as after restoring a backup
// elsewhere, reads as empty: the device then refuses the sign-in, and it must be typed again.
func (v vault) open(stored string) string {
	h, sealed := strings.CutPrefix(stored, sealedPrefix)
	if !sealed {
		return stored
	}
	b, err := hex.DecodeString(h)
	if err != nil {
		return ""
	}
	plain, err := v.key.Open(nil, nil, b, vaultAAD)
	if err != nil {
		return ""
	}
	return string(plain)
}

// sealFields seals fields of now before a save; the mask keeps the value that old holds.
func (v vault) sealFields(now, old row, fields []string) {
	for _, f := range fields {
		switch s, ok := now[f].(string); {
		case !ok:
		case s == mask:
			now[f] = old[f]
		default:
			now[f] = v.seal(s)
		}
	}
}

func maskFields(r row, fields []string) {
	for _, f := range fields {
		if s, _ := r[f].(string); s != "" {
			r[f] = mask
		}
	}
}
