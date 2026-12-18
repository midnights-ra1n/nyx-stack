package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"strconv"
)

// Signatures, and the envelope of the relay: `crates/nyx-proto/src/relay.rs` describes both.

const (
	relayPath      = "/_relay"
	sealed    byte = 0
	plain     byte = 1
	nonceLen       = 12
)

type reqHead struct {
	M string      `json:"m"`
	P string      `json:"p"`
	H [][2]string `json:"h"`
	T uint64      `json:"t"`
}

type resHead struct {
	S int         `json:"s"`
	H [][2]string `json:"h"`
}

// sign is the hex HMAC-SHA256 of `"{ts}\n{payload}"`. The key itself never travels.
func sign(key string, ts uint64, payload []byte) string {
	m := hmac.New(sha256.New, []byte(key))
	m.Write([]byte(strconv.FormatUint(ts, 10) + "\n"))
	m.Write(payload)
	return hex.EncodeToString(m.Sum(nil))
}

func verify(key string, ts uint64, payload []byte, sig string) bool {
	return hmac.Equal([]byte(sign(key, ts, payload)), []byte(sig))
}

func sha256Hex(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// relayCipher takes 64 hex characters, as `openssl rand -hex 32` prints; nil for anything else.
func relayCipher(key string) cipher.AEAD {
	raw, err := hex.DecodeString(key)
	if err != nil || len(raw) != 32 {
		return nil
	}
	block, err := aes.NewCipher(raw)
	if err != nil {
		return nil
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil
	}
	return aead
}

func seal(k cipher.AEAD, aad, text []byte) []byte {
	nonce := make([]byte, nonceLen, nonceLen+len(text)+k.Overhead())
	rand.Read(nonce) // never fails: the program stops without a random source
	return k.Seal(nonce, nonce, text, aad)
}

func unseal(k cipher.AEAD, aad, box []byte) ([]byte, bool) {
	if len(box) < nonceLen {
		return nil, false
	}
	text, err := k.Open(nil, box[:nonceLen], box[nonceLen:], aad)
	return text, err == nil
}

func pack(head any, body []byte) []byte {
	h, _ := json.Marshal(head) // strings and numbers only
	out := binary.BigEndian.AppendUint32(make([]byte, 0, 4+len(h)+len(body)), uint32(len(h)))
	return append(append(out, h...), body...)
}

func unpack(buf []byte, head any) ([]byte, bool) {
	if len(buf) < 4 {
		return nil, false
	}
	n := uint64(binary.BigEndian.Uint32(buf))
	if uint64(len(buf)-4) < n {
		return nil, false
	}
	return buf[4+n:], json.Unmarshal(buf[4:4+n], head) == nil
}
