package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"
)

// wisp is one member's private FinalWisp. FinalWisp takes one --upstream per process, so each home
// computer in use gets its own, started by its first tunnel and stopped when none have been open for a while.
type wisp struct {
	password string // this process's SOCKS password
	cmd      *exec.Cmd
	dir      string
	proxy    *httputil.ReverseProxy
	ready    chan struct{} // closed once it answers, or failed to
	err      error
	exited   chan struct{}

	mu      sync.Mutex
	open    int
	idle    *time.Timer
	stopped bool
}

func (b *broker) startWisp(relay string, onExit func()) *wisp {
	w := &wisp{password: rand.Text(), ready: make(chan struct{}), exited: make(chan struct{})}
	go func() {
		w.err = w.run(b, relay, onExit)
		if w.err != nil {
			slog.Error("finalwisp did not start", "relay", relay, "error", w.err)
			close(w.exited)
			onExit()
		}
		close(w.ready)
	}()
	return w
}

func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

func (w *wisp) run(b *broker, relay string, onExit func()) (err error) {
	if w.dir, err = os.MkdirTemp("", "home-"); err != nil { // 0700
		return err
	}
	defer func() {
		if err != nil {
			_ = os.RemoveAll(w.dir)
		}
	}()
	port, err := freePort()
	if err != nil {
		return err
	}
	socket := filepath.Join(w.dir, "s")
	// In a file, not arguments: other users can read a process's arguments.
	// - No mem-budget: FinalWisp measures its whole cgroup against it, and every process here shares
	//   one, so a small budget each refuses everybody. The container's own limit is what they use.
	// - Names are resolved at home (socks5h), so sites see one place, DNS included.
	// - FinalWisp can't run without a TCP listener. Requiring a PROXY header from an address nobody
	//   has shuts that one, leaving the Unix socket in a folder only this user can open.
	conf := fmt.Sprintf(`host 127.0.0.1
port %d
listen-unix %s
unix-mode 600
proxy-protocol tcp
proxy-protocol-from 192.0.2.1/32
upstream socks5h://%s:%s@%s
upstream-trust-dns
upstream-pipeline
connect-timeout 20
block-ports 25
no-udp
workers 1
drain-secs 0
log-level warn
`, port, socket, relay, w.password, b.socks.Addr())
	file := filepath.Join(w.dir, "conf")
	if err = os.WriteFile(file, []byte(conf), 0o600); err != nil {
		return err
	}
	w.cmd = exec.Command(b.cfg.finalwisp, "--config", file)
	w.cmd.Stdout, w.cmd.Stderr = os.Stderr, os.Stderr
	if err = w.cmd.Start(); err != nil {
		return err
	}
	gone := make(chan struct{})
	go func() { _ = w.cmd.Wait(); close(gone) }()

	dial := func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if c, e := dial(context.Background(), "", ""); e == nil {
			_ = c.Close()
			break
		}
		select {
		case <-gone:
			return errors.New("it exited right away")
		default:
		}
		if time.Now().After(deadline) {
			_ = w.cmd.Process.Kill()
			return errors.New("it never answered")
		}
	}
	w.proxy = &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.Out.URL.Scheme, r.Out.URL.Host, r.Out.URL.Path, r.Out.URL.RawQuery = "http", "wisp", "/", ""
			r.Out.Header.Del("Cookie")
			r.Out.Header.Del("Authorization")
		},
		Transport: &http.Transport{DialContext: dial, DisableCompression: true},
		ErrorLog:  slog.NewLogLogger(slog.Default().Handler(), slog.LevelDebug),
	}
	go func() {
		<-gone
		_ = os.RemoveAll(w.dir)
		close(w.exited)
		onExit()
	}()
	return nil
}

// serve carries one browser's tunnel until it closes.
func (w *wisp) serve(rw http.ResponseWriter, r *http.Request, idle time.Duration) {
	select {
	case <-w.ready:
	case <-r.Context().Done():
		return
	}
	w.mu.Lock()
	if w.err != nil || w.stopped {
		w.mu.Unlock()
		http.Error(rw, "unavailable", http.StatusServiceUnavailable)
		return
	}
	w.open++
	if w.idle != nil {
		w.idle.Stop()
	}
	w.mu.Unlock()
	defer func() {
		w.mu.Lock()
		defer w.mu.Unlock()
		if w.open--; w.open == 0 && !w.stopped {
			w.idle = time.AfterFunc(idle, func() {
				w.mu.Lock()
				quiet := w.open == 0
				w.mu.Unlock()
				if quiet {
					w.stop()
				}
			})
		}
	}()
	w.proxy.ServeHTTP(rw, r)
}

func (w *wisp) stop() {
	w.mu.Lock()
	w.stopped = true
	w.mu.Unlock()
	go func() {
		<-w.ready
		if w.err == nil {
			_ = w.cmd.Process.Kill()
		}
	}()
}
