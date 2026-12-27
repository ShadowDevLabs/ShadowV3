// The home relay's broker, on Shadow's server next to FinalWisp. A member's home computer dials in and
// stays linked; that member's tabs open tunnels here, and each goes through a FinalWisp of their own
// whose upstream is that computer:
//
//	browser -> Caddy -> broker /tunnel -> their FinalWisp -> broker SOCKS -> their computer -> site
//
// Shadow decides who may do what (src/server/accounts/home.mjs); this only asks it.
package main

import (
	"bytes"
	"cmp"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/coder/websocket"
	"github.com/hashicorp/yamux"

	"shadow/home-relay/wire"
)

type config struct {
	key, shadow, listen, finalwisp, apps string
	idle, recheck                        time.Duration
	maxWisps, maxStreams                 int
}

type broker struct {
	cfg   config
	socks net.Listener
	http  *http.Client

	mu    sync.Mutex
	links map[string]*link // by relay id
	wisps map[string]*wisp // by relay id
}

// link is one home computer that is connected now.
type link struct {
	id      string
	uid     int64
	ip      string
	since   time.Time
	ws      *websocket.Conn
	session *yamux.Session
	max     int
}

func (l *link) dial(host string, port uint16) (net.Conn, byte) {
	if l.session.NumStreams() >= l.max {
		return nil, wire.Failed
	}
	s, err := l.session.OpenStream()
	if err != nil {
		return nil, wire.Failed
	}
	_ = s.SetDeadline(time.Now().Add(25 * time.Second))
	var status [1]byte
	if err = wire.WriteDial(s, host, port); err == nil {
		_, err = io.ReadFull(s, status[:])
	}
	if err != nil {
		wire.Reset(s)
		return nil, wire.TimedOut
	}
	if status[0] != wire.OK {
		_ = s.Close()
		return nil, status[0]
	}
	_ = s.SetDeadline(time.Time{})
	return s, wire.OK
}

func (l *link) close(code websocket.StatusCode, why string) {
	go func() { // Close waits for the other side to answer
		_ = l.ws.Close(code, why)
		_ = l.session.Close()
	}()
}

// ask puts a question to Shadow. A nil error with a status other than 200 is Shadow's "no".
func (b *broker) ask(ctx context.Context, path string, question, answer any) (int, error) {
	body, err := json.Marshal(question)
	if err != nil {
		return 0, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, b.cfg.shadow+"/v1/api/home-broker/"+path, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+b.cfg.key)
	req.Header.Set("Content-Type", "application/json")
	res, err := b.http.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusOK {
		return res.StatusCode, json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(answer)
	}
	if res.StatusCode >= 500 {
		return 0, fmt.Errorf("Shadow answered %d", res.StatusCode)
	}
	return res.StatusCode, nil
}

type relayInfo struct {
	ID  string `json:"id"`
	UID int64  `json:"uid"`
}

func clientIP(r *http.Request) string {
	if ip := net.ParseIP(r.Header.Get("X-Real-IP")); ip != nil {
		return ip.String()
	}
	parts := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
	if ip := net.ParseIP(strings.TrimSpace(parts[len(parts)-1])); ip != nil {
		return ip.String()
	}
	return ""
}

// serveLink: a home computer dials in with its own key.
func (b *broker) serveLink(w http.ResponseWriter, r *http.Request) {
	key, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	question := map[string]string{"key": key}
	var who relayInfo
	status, err := b.ask(r.Context(), "link", question, &who)
	if err != nil {
		slog.Warn("could not ask Shadow about a link", "error", err)
		http.Error(w, "try again", http.StatusServiceUnavailable)
		return
	}
	if status != http.StatusOK {
		http.Error(w, "refused", status) // 410: removed from the account. 403: not allowed right now.
		return
	}
	ip := clientIP(r)
	// The computer won't connect to its own network's public address, so tell it which one that is.
	w.Header().Set("X-Relay-Address", ip)
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true}) // no browser involved: the key is the check
	if err != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	session, err := yamux.Client(wire.Conn(ctx, ws), wire.Config())
	if err != nil {
		_ = ws.CloseNow()
		return
	}
	l := &link{id: who.ID, uid: who.UID, ip: ip, since: time.Now(), ws: ws, session: session, max: b.cfg.maxStreams}
	b.mu.Lock()
	old := b.links[l.id]
	b.links[l.id] = l
	b.mu.Unlock()
	if old != nil {
		old.close(wire.CloseReplaced, "linked again")
	}
	slog.Info("computer linked", "relay", l.id, "uid", l.uid)

	tick := time.NewTicker(b.cfg.recheck)
	defer tick.Stop()
watch:
	for {
		select {
		case <-session.CloseChan():
			break watch
		case <-tick.C:
			if status, err := b.ask(ctx, "link", question, &who); err == nil && status != http.StatusOK {
				b.stopWisp(l.id)
				_ = ws.Close(websocket.StatusPolicyViolation, "no longer allowed") // it asks again and hears why
				break watch
			}
		}
	}
	b.mu.Lock()
	current := b.links[l.id] == l
	if current {
		delete(b.links, l.id)
	}
	b.mu.Unlock()
	if current {
		b.stopWisp(l.id) // tabs notice at once instead of waiting on dead connections
	}
	_ = session.Close()
	_ = ws.CloseNow()
	slog.Info("computer gone", "relay", l.id, "uid", l.uid)
}

// serveTunnel: a member's tab opens its Wisp connection.
func (b *broker) serveTunnel(w http.ResponseWriter, r *http.Request) {
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		http.NotFound(w, r)
		return
	}
	var who relayInfo
	status, err := b.ask(r.Context(), "tunnel", map[string]string{
		"host": r.Host, "origin": r.Header.Get("Origin"), "cookie": r.Header.Get("Cookie"),
	}, &who)
	if err != nil {
		slog.Warn("could not ask Shadow about a tunnel", "error", err)
		http.Error(w, "try again", http.StatusServiceUnavailable)
		return
	}
	if status != http.StatusOK {
		http.Error(w, "refused", status)
		return
	}
	b.mu.Lock()
	l := b.links[who.ID]
	if l == nil || l.uid != who.UID {
		b.mu.Unlock()
		http.Error(w, "offline", http.StatusServiceUnavailable)
		return
	}
	fw := b.wisps[who.ID]
	if fw == nil {
		if len(b.wisps) >= b.cfg.maxWisps {
			b.mu.Unlock()
			slog.Error("too many home relays in use", "max", b.cfg.maxWisps)
			http.Error(w, "busy", http.StatusServiceUnavailable)
			return
		}
		fw = b.startWisp(who.ID, func() {
			b.mu.Lock()
			if b.wisps[who.ID] == fw {
				delete(b.wisps, who.ID)
			}
			b.mu.Unlock()
		})
		b.wisps[who.ID] = fw
	}
	b.mu.Unlock()
	fw.serve(w, r, b.cfg.idle)
}

func (b *broker) stopWisp(id string) {
	b.mu.Lock()
	w := b.wisps[id]
	delete(b.wisps, id)
	b.mu.Unlock()
	if w != nil {
		w.stop()
	}
}

// ---- what Shadow asks, with the shared key

func (b *broker) keyed(next http.HandlerFunc) http.HandlerFunc {
	want := []byte("Bearer " + b.cfg.key)
	return func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), want) != 1 {
			http.NotFound(w, r)
			return
		}
		next(w, r)
	}
}

// GET /state/{uid}: which of a member's computers are connected.
func (b *broker) serveState(w http.ResponseWriter, r *http.Request) {
	uid, _ := strconv.ParseInt(r.PathValue("uid"), 10, 64)
	type online struct {
		ID    string `json:"id"`
		IP    string `json:"ip"`
		Since int64  `json:"since"`
	}
	list := []online{}
	b.mu.Lock()
	for _, l := range b.links {
		if l.uid == uid {
			list = append(list, online{l.id, l.ip, l.since.UnixMilli()})
		}
	}
	b.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(list)
}

// POST /drop {"id", "unlink"}: end a computer's tunnels, and with unlink its connection too.
func (b *broker) serveDrop(w http.ResponseWriter, r *http.Request) {
	var q struct {
		ID     string `json:"id"`
		Unlink bool   `json:"unlink"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&q) != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	b.stopWisp(q.ID)
	if q.Unlink {
		b.mu.Lock()
		l := b.links[q.ID]
		b.mu.Unlock()
		if l != nil {
			l.close(websocket.StatusPolicyViolation, "removed")
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

var appName = regexp.MustCompile(`^[a-z0-9-]+$`)

// GET /app/{target}: the home app, built into this image.
func (b *broker) serveApp(w http.ResponseWriter, r *http.Request) {
	target := r.PathValue("target")
	if !appName.MatchString(target) {
		http.NotFound(w, r)
		return
	}
	http.ServeFile(w, r, filepath.Join(b.cfg.apps, target))
}

func (b *broker) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /link", b.serveLink)
	mux.HandleFunc("GET /tunnel", b.serveTunnel)
	mux.HandleFunc("GET /state/{uid}", b.keyed(b.serveState))
	mux.HandleFunc("POST /drop", b.keyed(b.serveDrop))
	mux.HandleFunc("GET /app/{target}", b.keyed(b.serveApp))
	return mux
}

func newBroker(cfg config) (*broker, error) {
	socks, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	b := &broker{cfg: cfg, socks: socks, http: &http.Client{}, links: map[string]*link{}, wisps: map[string]*wisp{}}
	go b.serveSocks()
	return b, nil
}

func (b *broker) close() {
	_ = b.socks.Close()
	b.mu.Lock()
	wisps, links := b.wisps, b.links
	b.wisps, b.links = map[string]*wisp{}, map[string]*link{}
	b.mu.Unlock()
	for _, l := range links {
		_ = l.session.Close()
	}
	for _, w := range wisps {
		w.stop()
	}
	for _, w := range wisps {
		select {
		case <-w.exited:
		case <-time.After(3 * time.Second):
		}
	}
}

func number(name string, fallback int) int {
	if n, err := strconv.Atoi(os.Getenv(name)); err == nil && n > 0 {
		return n
	}
	return fallback
}

func main() {
	cfg := config{
		key:        os.Getenv("SHADOW_HOME_KEY"),
		shadow:     strings.TrimRight(cmp.Or(os.Getenv("SHADOW_HOME_APP"), "http://127.0.0.1:7778"), "/"),
		listen:     cmp.Or(os.Getenv("SHADOW_HOME_LISTEN"), "127.0.0.1:6002"),
		finalwisp:  cmp.Or(os.Getenv("SHADOW_HOME_FINALWISP"), "/finalwisp"),
		apps:       cmp.Or(os.Getenv("SHADOW_HOME_APPS"), "/apps"),
		idle:       2 * time.Minute,
		recheck:    5 * time.Minute,
		maxWisps:   number("SHADOW_HOME_MAX", 500),
		maxStreams: number("SHADOW_HOME_STREAMS", 1024),
	}
	if len(cfg.key) < 32 {
		slog.Error("SHADOW_HOME_KEY must be set to at least 32 characters, the same as in Shadow's .env")
		os.Exit(2)
	}
	b, err := newBroker(cfg)
	if err != nil {
		slog.Error("could not start", "error", err)
		os.Exit(1)
	}
	server := &http.Server{Addr: cfg.listen, Handler: b.handler(), ReadHeaderTimeout: 10 * time.Second}
	stop, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	go func() {
		<-stop.Done()
		b.close()
		_ = server.Close()
	}()
	slog.Info("home relay broker is up", "listen", cfg.listen, "shadow", cfg.shadow)
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		slog.Error("stopped", "error", err)
		b.close()
		os.Exit(1)
	}
	b.close()
}
