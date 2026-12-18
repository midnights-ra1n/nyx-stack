package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/protocol/webauthncbor"
	"github.com/go-webauthn/webauthn/protocol/webauthncose"
	"github.com/go-webauthn/webauthn/webauthn"
)

const (
	flowLife = 5 * time.Minute
	// Anyone can start a sign-in, so what is kept for one is bounded.
	maxFlows = 1000
)

// newPasskeys is nil without HTTPS: browsers refuse passkeys there.
func newPasskeys(publicURL string) *webauthn.WebAuthn {
	u, err := url.Parse(publicURL)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" {
		return nil
	}
	w, err := webauthn.New(&webauthn.Config{RPID: u.Hostname(), RPDisplayName: "Nyx", RPOrigins: []string{"https://" + u.Host}})
	if err != nil {
		return nil
	}
	return w
}

// savedKey is a passkey as the database holds it: the format of webauthn-rs, which the server in
// Rust wrote. Kept as it is, so that nobody loses theirs by changing server, in either direction.
type savedKey struct {
	ID   b64 `json:"cred_id"`
	Cred struct {
		Type string `json:"type_"`
		Key  struct {
			EC  *ecKey  `json:"EC_EC2,omitempty"`
			RSA *rsaKey `json:"RSA,omitempty"`
		} `json:"key"`
	} `json:"cred"`
	Counter        uint32          `json:"counter"`
	Transports     json.RawMessage `json:"transports"`
	Verified       bool            `json:"user_verified"`
	BackupEligible bool            `json:"backup_eligible"`
	BackupState    bool            `json:"backup_state"`
	Policy         string          `json:"registration_policy"`
	Extensions     json.RawMessage `json:"extensions"`
	Attestation    json.RawMessage `json:"attestation"`
	Format         string          `json:"attestation_format"`
}

type ecKey struct {
	Curve string `json:"curve"`
	X     b64    `json:"x"`
	Y     b64    `json:"y"`
}

type rsaKey struct {
	N b64    `json:"n"`
	E [3]int `json:"e"`
}

type b64 []byte

func (b b64) MarshalText() ([]byte, error) {
	return []byte(base64.RawURLEncoding.EncodeToString(b)), nil
}
func (b *b64) UnmarshalText(t []byte) (err error) {
	*b, err = base64.RawURLEncoding.DecodeString(string(t))
	return err
}

// The algorithms offered, the two every authenticator has one of.
var passkeyAlgs = map[string]webauthncose.COSEAlgorithmIdentifier{"ES256": webauthncose.AlgES256, "RS256": webauthncose.AlgRS256}

func (k savedKey) credential() (c webauthn.Credential, err error) {
	alg, ok := passkeyAlgs[k.Cred.Type]
	var key any
	switch ec, rsa := k.Cred.Key.EC, k.Cred.Key.RSA; {
	case ok && ec != nil && ec.Curve == "SECP256R1":
		key = webauthncose.EC2PublicKeyData{PublicKeyData: webauthncose.PublicKeyData{KeyType: int64(webauthncose.EllipticKey), Algorithm: int64(alg)},
			Curve: int64(webauthncose.P256), XCoord: ec.X, YCoord: ec.Y}
	case ok && rsa != nil:
		key = webauthncose.RSAPublicKeyData{PublicKeyData: webauthncose.PublicKeyData{KeyType: int64(webauthncose.RSAKey), Algorithm: int64(alg)},
			Modulus: rsa.N, Exponent: []byte{byte(rsa.E[0]), byte(rsa.E[1]), byte(rsa.E[2])}}
	default:
		return c, errors.New("unknown kind of passkey " + k.Cred.Type)
	}
	c.ID = k.ID
	c.PublicKey, err = webauthncbor.Marshal(key)
	c.Flags = webauthn.CredentialFlags{UserPresent: true, UserVerified: k.Verified, BackupEligible: k.BackupEligible, BackupState: k.BackupState}
	c.Authenticator.SignCount = k.Counter
	return c, err
}

func saved(c *webauthn.Credential) (k savedKey, err error) {
	key, err := webauthncose.ParsePublicKey(c.PublicKey)
	if err != nil {
		return k, err
	}
	switch key := key.(type) {
	case webauthncose.EC2PublicKeyData:
		k.Cred.Type, k.Cred.Key.EC = "ES256", &ecKey{"SECP256R1", key.XCoord, key.YCoord}
		if key.Algorithm != int64(webauthncose.AlgES256) || key.Curve != int64(webauthncose.P256) {
			return k, errors.New("unknown curve")
		}
	case webauthncose.RSAPublicKeyData:
		if key.Algorithm != int64(webauthncose.AlgRS256) || len(key.Exponent) != 3 {
			return k, errors.New("unknown RSA key")
		}
		k.Cred.Type, k.Cred.Key.RSA = "RS256", &rsaKey{key.Modulus, [3]int{int(key.Exponent[0]), int(key.Exponent[1]), int(key.Exponent[2])}}
	default:
		return k, errors.New("unknown kind of key")
	}
	k.ID, k.Counter = c.ID, c.Authenticator.SignCount
	k.Verified, k.BackupEligible, k.BackupState = c.Flags.UserVerified, c.Flags.BackupEligible, c.Flags.BackupState
	k.Policy, k.Format, k.Transports = "required", "none", json.RawMessage("null")
	k.Extensions = json.RawMessage(`{"cred_protect":"Ignored","hmac_create_secret":"NotRequested","appid":"NotRequested","cred_props":"Ignored"}`)
	k.Attestation = json.RawMessage(`{"data":"None","metadata":"None"}`)
	return k, nil
}

type passkeyUser struct {
	uid, email string
	ids        []string // of the records, in the order of creds
	creds      []webauthn.Credential
}

func (u *passkeyUser) WebAuthnID() []byte {
	h := sha256.Sum256([]byte(u.uid))
	return h[:16]
}
func (u *passkeyUser) WebAuthnName() string                       { return u.email }
func (u *passkeyUser) WebAuthnDisplayName() string                { return u.email }
func (u *passkeyUser) WebAuthnCredentials() []webauthn.Credential { return u.creds }

func (s *Server) passkeyUser(r *http.Request, user row) (*passkeyUser, error) {
	u := &passkeyUser{uid: str(user, "id"), email: str(user, "email")}
	rows, err := s.db.list(r.Context(), "passkeys", "user = "+quote(u.uid), "")
	for _, p := range rows {
		if c, err := readKey(p["data"]); err == nil {
			u.ids, u.creds = append(u.ids, str(p, "id")), append(u.creds, c)
		}
	}
	return u, err
}

func readKey(data any) (c webauthn.Credential, err error) {
	b, err := json.Marshal(data)
	if err != nil {
		return c, err
	}
	var k struct{ Cred savedKey }
	if err := json.Unmarshal(b, &k); err != nil {
		return c, err
	}
	return k.Cred.credential()
}

type flow struct {
	session webauthn.SessionData
	uid     string
	at      time.Time
}

// flows are ceremonies in progress, in memory.
type flows struct {
	mu   sync.Mutex
	open map[string]flow
}

func (f *flows) start(id string, s *webauthn.SessionData, uid string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	maps.DeleteFunc(f.open, func(_ string, o flow) bool { return time.Since(o.at) >= flowLife })
	for old := range f.open {
		if len(f.open) < maxFlows {
			break
		}
		delete(f.open, old)
	}
	f.open[id] = flow{*s, uid, time.Now()}
}

// take gives a ceremony once: an answer cannot be replayed.
func (f *flows) take(id string) (flow, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	o, ok := f.open[id]
	delete(f.open, id)
	return o, ok && time.Since(o.at) < flowLife
}

func (s *Server) passkeyRoutes() {
	s.route(me, "POST /api/auth/passkey/register/start", s.registerStart)
	s.route(me, "POST /api/auth/passkey/register/finish", s.registerFinish)
	s.route(anyone, "POST /api/auth/passkey/login/start", s.passkeyStart)
	s.route(anyone, "POST /api/auth/passkey/login/finish", s.passkeyFinish)
	s.route(me, "GET /api/auth/passkeys", func(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
		rows, err := s.db.list(r.Context(), "passkeys", "user = "+quote(c.uid), "created")
		for i, p := range rows {
			rows[i] = pick(p, "id", "name", "created")
		}
		return rows, err
	})
	s.route(me, "DELETE /api/auth/passkeys/{id}", func(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
		return nil, s.deleteOwn(r, c, "passkeys")
	})
}

var errNoHTTPS = badRequest("passkeys require an https:// NYX_PUBLIC_URL")

func (s *Server) registerStart(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	if s.passkeys == nil {
		return nil, errNoHTTPS
	}
	user, err := s.db.get(r.Context(), "users", c.uid)
	if err != nil {
		return nil, err
	}
	u, err := s.passkeyUser(r, user)
	if err != nil {
		return nil, err
	}
	var have []protocol.CredentialDescriptor
	for _, k := range u.creds {
		have = append(have, k.Descriptor())
	}
	options, session, err := s.passkeys.BeginRegistration(u, webauthn.WithExclusions(have),
		webauthn.WithCredentialParameters([]protocol.CredentialParameter{{Type: protocol.PublicKeyCredentialType, Algorithm: webauthncose.AlgES256}, {Type: protocol.PublicKeyCredentialType, Algorithm: webauthncose.AlgRS256}}),
		webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{ResidentKey: protocol.ResidentKeyRequirementDiscouraged, UserVerification: protocol.VerificationRequired}))
	if err != nil {
		return nil, err
	}
	s.flows.start("register "+c.uid, session, c.uid)
	return options, nil
}

func (s *Server) registerFinish(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	var b struct {
		Name       string
		Credential json.RawMessage
	}
	if s.passkeys == nil {
		return nil, errNoHTTPS
	}
	if err := body(r, &b); err != nil {
		return nil, err
	}
	f, ok := s.flows.take("register " + c.uid)
	if !ok {
		return nil, badRequest("no registration in progress")
	}
	answer, err := protocol.ParseCredentialCreationResponseBytes(b.Credential)
	if err != nil {
		return nil, badRequest("unreadable passkey")
	}
	cred, err := s.passkeys.CreateCredential(&passkeyUser{uid: c.uid}, f.session, answer)
	if err != nil {
		return nil, badRequest("passkey refused: " + err.Error())
	}
	k, err := saved(cred)
	if err != nil {
		return nil, badRequest("passkey refused: " + err.Error())
	}
	_, err = s.db.create(r.Context(), "passkeys", row{"user": c.uid, "name": b.Name, "data": row{"cred": k}})
	return nil, err
}

func (s *Server) passkeyStart(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	var b struct{ Email string }
	if s.passkeys == nil {
		return nil, errNoHTTPS
	}
	if err := body(r, &b); err != nil {
		return nil, err
	}
	filter := ""
	if b.Email = strings.TrimSpace(b.Email); b.Email != "" {
		filter = "email = " + quote(b.Email)
	}
	users, err := s.db.list(r.Context(), "users", filter, "")
	if err != nil {
		return nil, err
	}
	if len(users) > 1 { // the email can be left out where there is a single account
		return nil, badRequest("enter your email first: this server has several accounts")
	}
	none := badRequest("no passkey for this account")
	if len(users) == 0 {
		return nil, none
	}
	u, err := s.passkeyUser(r, users[0])
	if err != nil {
		return nil, err
	}
	if len(u.creds) == 0 {
		return nil, none
	}
	options, session, err := s.passkeys.BeginLogin(u, webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		return nil, err
	}
	id := randomHex(16)
	s.flows.start(id, session, u.uid)
	return row{"flow": id, "options": options}, nil
}

func (s *Server) passkeyFinish(w http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	var b struct {
		Flow       string
		Credential json.RawMessage
	}
	if s.passkeys == nil {
		return nil, errNoHTTPS
	}
	if err := body(r, &b); err != nil {
		return nil, err
	}
	f, ok := s.flows.take(b.Flow)
	if !ok || strings.HasPrefix(b.Flow, "register ") {
		return nil, badRequest("login expired, try again")
	}
	rejected := refuse(http.StatusUnauthorized, "passkey rejected")
	answer, err := protocol.ParseCredentialRequestResponseBytes(b.Credential)
	if err != nil {
		return nil, rejected
	}
	user, err := s.db.get(r.Context(), "users", f.uid)
	if err != nil {
		return nil, err
	}
	u, err := s.passkeyUser(r, user)
	if err != nil {
		return nil, err
	}
	// A counter that did not go up is a copy of the key.
	cred, err := s.passkeys.ValidateLogin(u, f.session, answer)
	if err != nil || cred.Authenticator.CloneWarning {
		return nil, rejected
	}
	for i, k := range u.creds {
		if string(k.ID) != string(cred.ID) || k.Authenticator.SignCount == cred.Authenticator.SignCount && k.Flags.BackupState == cred.Flags.BackupState {
			continue
		}
		p, err := s.db.get(r.Context(), "passkeys", u.ids[i])
		if err != nil {
			return nil, err
		}
		data, _ := p["data"].(row)
		c, _ := data["cred"].(row)
		c["counter"], c["backup_state"] = cred.Authenticator.SignCount, cred.Flags.BackupState
		if _, err := s.db.update(r.Context(), "passkeys", u.ids[i], row{"data": data}); err != nil {
			return nil, err
		}
	}
	s.audit(r.Context(), u.email, "web", "login", "", "passkey")
	s.signIn(w, r, u.uid)
	return row{"email": u.email}, nil
}
