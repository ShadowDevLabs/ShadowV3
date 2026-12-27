package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/hashicorp/yamux"

	"shadow/home-relay/wire"
)

const key = "0123456789012345678901234567890123456789"

// setUp runs a broker against a stand-in Shadow. Computer "a" belongs to member 1, "b" to member 2.
func setUp(t *testing.T) (*broker, *httptest.Server) {
	shadow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+key {
			t.Error("asked without the key")
		}
		var q map[string]string
		_ = json.NewDecoder(r.Body).Decode(&q)
		who := map[string]string{"key-a": `{"id":"a","uid":1}`, "key-b": `{"id":"b","uid":2}`, "cookie-1": `{"id":"a","uid":1}`, "cookie-wrong": `{"id":"b","uid":1}`}[q["key"]+q["cookie"]]
		if who == "" {
			w.WriteHeader(http.StatusGone)
			return
		}
		_, _ = io.WriteString(w, who)
	}))
	t.Cleanup(shadow.Close)
	b, err := newBroker(config{key: key, shadow: shadow.URL, finalwisp: os.Getenv("FINALWISP"), idle: time.Minute, recheck: time.Hour, maxWisps: 5, maxStreams: 100})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(b.handler())
	t.Cleanup(func() { b.close(); server.Close() })
	return b, server
}

// computer links with a key and answers every dial by saying what it was asked for.
func computer(t *testing.T, server *httptest.Server, secret string) *yamux.Session {
	t.Helper()
	ws, _, err := websocket.Dial(context.Background(), server.URL+"/link", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + secret}}})
	if err != nil {
		t.Fatal(err)
	}
	session, err := yamux.Server(wire.Conn(context.Background(), ws), wire.Config())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	go func() {
		for {
			s, err := session.AcceptStream()
			if err != nil {
				return
			}
			go func() {
				host, port, _ := wire.ReadDial(s)
				if host == "closed.test" {
					_, _ = s.Write([]byte{wire.Refused})
				} else {
					_, _ = fmt.Fprintf(s, "%c%s:%d via %s", wire.OK, host, port, secret)
				}
				_ = s.Close()
			}()
		}
	}()
	return session
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for range 200 {
		if ok() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("never: " + what)
}

func (b *broker) linked(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.links[id] != nil
}

func socks(t *testing.T, b *broker, user, pass, host string) (reply byte, body string) {
	c, err := net.Dial("tcp", b.socks.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(5 * time.Second))
	m := []byte{5, 1, 2, 1, byte(len(user))}
	m = append(append(m, user...), byte(len(pass)))
	m = append(append(m, pass...), 5, 1, 0, 3, byte(len(host)))
	m = append(append(m, host...), 0, 80)
	_, _ = c.Write(m) // all at once, as --upstream-pipeline does
	head := make([]byte, 4)
	if _, err := io.ReadFull(c, head); err != nil || head[3] != 0 {
		return 255, ""
	}
	answer := make([]byte, 10)
	if _, err := io.ReadFull(c, answer); err != nil {
		return 255, ""
	}
	rest, _ := io.ReadAll(c)
	return answer[1], string(rest)
}

func TestSocksGoesToTheRightComputer(t *testing.T) {
	b, server := setUp(t)
	computer(t, server, "key-a")
	computer(t, server, "key-b")
	eventually(t, "both linked", func() bool { return b.linked("a") && b.linked("b") })
	b.mu.Lock()
	b.wisps["a"], b.wisps["b"] = &wisp{password: "pa", ready: make(chan struct{})}, &wisp{password: "pb", ready: make(chan struct{})}
	b.mu.Unlock()
	if r, body := socks(t, b, "a", "pa", "site.test."); r != 0 || body != "site.test:80 via key-a" {
		t.Errorf("a: %d %q", r, body)
	}
	if r, body := socks(t, b, "b", "pb", "site.test"); r != 0 || body != "site.test:80 via key-b" {
		t.Errorf("b: %d %q", r, body)
	}
	if r, _ := socks(t, b, "a", "pa", "closed.test"); r != wire.Refused {
		t.Errorf("refused: %d", r)
	}
	for _, bad := range [][2]string{{"a", "pb"}, {"a", ""}, {"nobody", "pa"}} {
		if r, _ := socks(t, b, bad[0], bad[1], "site.test"); r != 255 {
			t.Errorf("%v got in", bad)
		}
	}
	b.mu.Lock()
	b.wisps = map[string]*wisp{} // stand-ins: nothing to stop
	b.mu.Unlock()
}

func TestLinksAndTheKey(t *testing.T) {
	b, server := setUp(t)
	_, res, err := websocket.Dial(context.Background(), server.URL+"/link", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer removed"}}})
	if err == nil || res.StatusCode != http.StatusGone {
		t.Error("a removed computer linked")
	}
	first := computer(t, server, "key-a")
	eventually(t, "linked", func() bool { return b.linked("a") })
	computer(t, server, "key-a")
	eventually(t, "the older link closed", first.IsClosed)
	if !b.linked("a") {
		t.Error("the newer link went with the older one")
	}
	for _, path := range []string{"/state/1", "/app/x"} {
		if res, err := http.Get(server.URL + path); err != nil || res.StatusCode != http.StatusNotFound {
			t.Errorf("%s answered without the key", path)
		}
	}
	req, _ := http.NewRequest("POST", server.URL+"/drop", strings.NewReader(`{"id":"a","unlink":true}`))
	req.Header.Set("Authorization", "Bearer "+key)
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != http.StatusNoContent {
		t.Error("drop failed")
	}
	eventually(t, "unlinked", func() bool { return !b.linked("a") })
}

// With FINALWISP=/path/to/finalwisp: a whole tunnel, held past FinalWisp's once-a-second checks.
func TestTunnel(t *testing.T) {
	if os.Getenv("FINALWISP") == "" {
		t.Skip("FINALWISP is not set")
	}
	b, server := setUp(t)
	open := func(cookie string) (*websocket.Conn, int) {
		ws, res, err := websocket.Dial(context.Background(), server.URL+"/tunnel", &websocket.DialOptions{HTTPHeader: http.Header{"Cookie": {cookie}}})
		if err != nil {
			if res == nil {
				t.Fatal(err)
			}
			return nil, res.StatusCode
		}
		return ws, 101
	}
	if _, code := open("cookie-1"); code != http.StatusServiceUnavailable {
		t.Errorf("offline: %d", code)
	}
	session := computer(t, server, "key-a")
	computer(t, server, "key-b")
	eventually(t, "linked", func() bool { return b.linked("a") && b.linked("b") })
	if _, code := open("cookie-none"); code != http.StatusGone {
		t.Errorf("signed out: %d", code)
	}
	if _, code := open("cookie-wrong"); code != http.StatusServiceUnavailable {
		t.Errorf("someone else's computer: %d", code)
	}
	for round := range 2 {
		ws, code := open("cookie-1")
		if code != 101 {
			t.Fatalf("round %d: %d", round, code)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		_, _, _ = ws.Read(ctx) // the first CONTINUE
		_ = ws.Write(ctx, websocket.MessageBinary, append([]byte{1, 1, 0, 0, 0, 1, 80, 0}, "site.test"...))
		got := ""
		for !strings.Contains(got, "via key-a") {
			_, m, err := ws.Read(ctx)
			if err != nil {
				t.Fatalf("round %d: %v after %q", round, err, got)
			}
			if m[0] == 2 {
				got += string(m[5:])
			}
		}
		cancel()
		_ = ws.CloseNow()
		time.Sleep(1500 * time.Millisecond)
	}
	ws, _ := open("cookie-1")
	_ = session.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for {
		if _, _, err := ws.Read(ctx); err != nil {
			break
		}
	}
	if ctx.Err() != nil {
		t.Error("the tunnel outlived its computer")
	}
}
