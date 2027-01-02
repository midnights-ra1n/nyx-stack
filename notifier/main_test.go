package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/nicholas-fedor/shoutrrr"
)

func withStdin(t *testing.T, body string) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	go func() { w.WriteString(body); w.Close() }()
	old := os.Stdin
	os.Stdin = r
	t.Cleanup(func() { os.Stdin = old })
}

func TestDeliversThroughGenericWebhook(t *testing.T) {
	var got string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got = string(b)
	}))
	defer srv.Close()
	url := "generic://" + strings.TrimPrefix(srv.URL, "http://") + "/hook?disabletls=yes"
	withStdin(t, `{"url":"`+url+`","title":"T","message":"hello"}`)
	if err := run(); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got, "hello") {
		t.Fatalf("message not delivered, body=%q", got)
	}
}

func TestRejectsBadInput(t *testing.T) {
	withStdin(t, `not json`)
	if run() == nil {
		t.Fatal("expected an error on invalid JSON")
	}
	withStdin(t, `{"url":"nosuchservice://x","message":"m"}`)
	if run() == nil {
		t.Fatal("expected an error on an unknown service")
	}
}

func TestErrorsKeepNoSecret(t *testing.T) {
	for in, want := range map[string]string{
		`Post "https://discord.com/api/webhooks/123/SECRET?wait=true": dial tcp: no such host`: `Post "https://discord.com/…": dial tcp: no such host`,
		`Post "https://me:SECRET@ntfy.lan:8443/nyx": EOF`:                                      `Post "https://ntfy.lan:8443/…": EOF`,
		`invalid notification URL: telegram://SECRET@telegram?chats=1`:                         `invalid notification URL: telegram://…`,
		`parse "ifttt://SECRET/?events=x": bad`:                                                `parse "ifttt://…": bad`,
		`status 500`:                                                                           `status 500`,
	} {
		if got := redact(in); got != want {
			t.Errorf("%s: %s", in, got)
		}
	}
}

// What the forms build, with the options the server adds, must be ones Shoutrrr accepts.
func TestAcceptsWhatNyxBuilds(t *testing.T) {
	for _, u := range []string{
		"discord://token@123?json=yes",
		"telegram://123456:ABC-def@telegram?chats=@ops&parsemode=HTML",
		"smtp://user:p%40ss%3Aw%2Frd@mail.example.com:587/?from=nyx%40example.com&to=a%40example.com%2Cb%40example.com&encryption=ExplicitTLS&usehtml=yes",
		"ntfy://user:pass@ntfy.sh/homelab?token=tk_abc",
		"teams://?host=https%3A%2F%2Fabc.environment.api.powerplatform.com%3A443%2Fpowerautomate%2Fautomations%2Fdirect%2Fworkflows%2F0123456789abcdef0123456789abcdef%2Ftriggers%2Fmanual%2Fpaths%2Finvoke%3Fapi-version%3D1%26sp%3D%252Ftriggers%252Fmanual%252Frun%26sv%3D1.0%26sig%3DaB-c_D",
		"gotify://gotify.example.com/AzyoeNS.D4iJLVa?extras=%7B%22client%3A%3Adisplay%22%3A%7B%22contentType%22%3A%22text%2Fmarkdown%22%7D%7D",
	} {
		if _, err := shoutrrr.CreateSender(u); err != nil {
			t.Errorf("%s: %v", u, err)
		}
	}
}
