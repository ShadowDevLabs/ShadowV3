package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/hashicorp/yamux"

	"shadow/home-relay/wire"
)

// The whole life of the app on a real system: opened from a download with a code in its name, linked,
// browsed through, then removed from the account. It installs into this user's profile, so it only
// runs where that's fine: SHADOW_RELAY_INSTALL_TEST=1 (.github/workflows/home-relay.yml).
func TestInstall(t *testing.T) {
	if os.Getenv("SHADOW_RELAY_INSTALL_TEST") != "1" {
		t.Skip("SHADOW_RELAY_INSTALL_TEST is not set")
	}
	const code, secret = "abcdefgh27", "the-key"
	var removed atomic.Bool
	links := make(chan *yamux.Session, 10)
	shadow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		who := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		switch r.Method + r.URL.Path + " " + who {
		case "GET/home/claim " + code:
			_, _ = io.WriteString(w, `{"account":"peak"}`)
		case "POST/home/claim " + code:
			var said struct{ Name, Platform string }
			_ = json.NewDecoder(r.Body).Decode(&said)
			if said.Name == "" || said.Platform != runtime.GOOS {
				t.Errorf("introduced itself as %+v", said)
			}
			_, _ = io.WriteString(w, `{"key":"`+secret+`","account":"peak"}`)
		case "GET/home/link " + secret:
			if removed.Load() {
				w.WriteHeader(http.StatusGone)
				return
			}
			ws, err := websocket.Accept(w, r, nil)
			if err != nil {
				return
			}
			session, err := yamux.Client(wire.Conn(context.Background(), ws), wire.Config())
			if err != nil {
				return
			}
			links <- session
			<-session.CloseChan()
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer shadow.Close()

	download := filepath.Join(t.TempDir(), "ShadowRelay-"+code+" (1).exe")
	flags := "-X main.origin=" + shadow.URL
	if runtime.GOOS == "windows" {
		flags += " -H windowsgui"
	}
	if out, err := exec.Command("go", "build", "-ldflags", flags, "-o", download, ".").CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	open, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	out, err := exec.CommandContext(open, download, "--yes").CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	if strings.Contains(string(out), "systemd isn't available") {
		t.Log("no systemd here: starting it by hand")
		if err := exec.Command(program(), "run").Start(); err != nil {
			t.Fatal(err)
		}
	}
	var session *yamux.Session
	select {
	case session = <-links:
	case <-time.After(30 * time.Second):
		t.Fatal("installed, but it never linked")
	}
	if runtime.GOOS == "windows" {
		for _, key := range []string{runEntry, `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\ShadowRelay`} {
			if out, err := exec.Command("reg", "query", key, "/s").CombinedOutput(); err != nil || !strings.Contains(string(out), program()) {
				t.Errorf("%s: %v\n%s", key, err, out)
			}
		}
	}

	ask := func(host string, port uint16) (byte, string) {
		s, err := session.OpenStream()
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		_ = s.SetDeadline(time.Now().Add(20 * time.Second))
		_ = wire.WriteDial(s, host, port)
		status := make([]byte, 1)
		if _, err := io.ReadFull(s, status); err != nil {
			t.Fatal(err)
		}
		if status[0] != wire.OK {
			return status[0], ""
		}
		_, _ = io.WriteString(s, "GET / HTTP/1.0\r\nHost: "+host+"\r\n\r\n")
		body, _ := io.ReadAll(s)
		return wire.OK, string(body)
	}
	if status, _ := ask("localhost", 80); status != wire.NotAllowed {
		t.Errorf("localhost: %d", status)
	}
	if os.Getenv("CI") != "" {
		if status, body := ask("example.com", 80); status != wire.OK || !strings.HasPrefix(body, "HTTP/1.") {
			t.Errorf("example.com: %d %.80q", status, body)
		}
	}

	// Removed from the account: it hears so when it links again, and cleans up after itself.
	removed.Store(true)
	_ = session.Close()
	for deadline := time.Now().Add(30 * time.Second); ; time.Sleep(200 * time.Millisecond) {
		_, e1 := os.Stat(program())
		_, e2 := os.Stat(settingsFile())
		if os.IsNotExist(e1) && os.IsNotExist(e2) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("it's still installed")
		}
	}
	if runtime.GOOS == "windows" {
		if out, _ := exec.Command("reg", "query", runEntry, "/s").CombinedOutput(); strings.Contains(string(out), "ShadowRelay") {
			t.Errorf("still starts with Windows:\n%s", out)
		}
	}
}

const runEntry = `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
