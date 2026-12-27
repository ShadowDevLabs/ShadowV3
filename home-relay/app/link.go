package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/hashicorp/yamux"

	"shadow/home-relay/wire"
)

// errRemoved: this computer isn't linked to an account any more.
var errRemoved = errors.New("this computer was removed from Shadow")

type problem struct{ text string }

func (p problem) Error() string { return p.text }

// call talks to Shadow's login site. `secret` is a setup code or this computer's key.
func call(ctx context.Context, method, path, secret string, body, answer any) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var data io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		data = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, origin+path, data)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return problem{"Shadow can't be reached. Check this computer's internet connection and try again."}
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 1<<16))
	if err != nil {
		return err
	}
	if res.StatusCode >= 300 {
		var said struct{ Error string }
		if json.Unmarshal(raw, &said) == nil && said.Error != "" {
			return problem{said.Error}
		}
		return problem{fmt.Sprintf("Shadow answered with an error (%d). Try again in a minute.", res.StatusCode)}
	}
	if answer == nil {
		return nil
	}
	return json.Unmarshal(raw, answer)
}

type offer struct {
	Account string `json:"account"`
}

func readOffer(ctx context.Context, code string) (o offer, err error) {
	err = call(ctx, http.MethodGet, "/home/claim", code, nil, &o)
	return
}

func claim(ctx context.Context, code string) (s settings, err error) {
	name, _ := os.Hostname()
	name = strings.TrimSuffix(name, ".local")
	err = call(ctx, http.MethodPost, "/home/claim", code, map[string]string{"name": name, "platform": runtime.GOOS}, &s)
	return
}

func sayGoodbye(key string) error {
	return call(context.Background(), http.MethodPost, "/home/bye", key, map[string]string{}, nil)
}

// stayLinked keeps this computer connected until ctx ends or it is removed from the account.
func stayLinked(ctx context.Context, key string, g *guard) error {
	wait := time.Second
	for {
		started := time.Now()
		pause, err := linkOnce(ctx, key, g)
		if errors.Is(err, errRemoved) {
			return err
		}
		if ctx.Err() != nil {
			return nil
		}
		if time.Since(started) > time.Minute {
			wait = time.Second
		}
		if pause == 0 {
			pause = wait/2 + rand.N(wait) // so computers don't all return at once after a restart
			wait = min(wait*2, time.Minute)
		}
		slog.Info("not linked, trying again", "in", pause.Round(time.Second), "error", err)
		select {
		case <-time.After(pause):
		case <-ctx.Done():
			return nil
		}
	}
}

func linkOnce(ctx context.Context, key string, g *guard) (pause time.Duration, err error) {
	dialing, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	ws, res, err := websocket.Dial(dialing, "ws"+strings.TrimPrefix(origin, "http")+"/home/link", &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + key}},
	})
	if err != nil {
		if res != nil && res.StatusCode == http.StatusGone {
			return 0, errRemoved
		}
		if res != nil && res.StatusCode == http.StatusForbidden { // the account may not use this right now
			return 10 * time.Minute, err
		}
		return 0, err
	}
	g.setPublic(res.Header.Get("X-Relay-Address"))
	living, stop := context.WithCancel(ctx)
	defer stop()
	session, err := yamux.Server(wire.Conn(living, ws), wire.Config())
	if err != nil {
		_ = ws.CloseNow()
		return 0, err
	}
	defer ws.CloseNow()
	defer session.Close()
	slog.Info("linked")
	for {
		s, err := session.AcceptStream()
		if err != nil {
			if websocket.CloseStatus(err) == wire.CloseReplaced {
				return 5 * time.Minute, err
			}
			return 0, err
		}
		go carry(living, s, g)
	}
}

func carry(ctx context.Context, s net.Conn, g *guard) {
	_ = s.SetDeadline(time.Now().Add(30 * time.Second))
	host, port, err := wire.ReadDial(s)
	if err != nil {
		wire.Reset(s)
		return
	}
	dialing, cancel := context.WithTimeout(ctx, 20*time.Second)
	out, status := g.dial(dialing, host, port)
	cancel()
	if _, err = s.Write([]byte{status}); err != nil || status != wire.OK {
		if out != nil {
			_ = out.Close()
		}
		_ = s.Close()
		return
	}
	_ = s.SetDeadline(time.Time{})
	wire.Splice(s, out)
}
