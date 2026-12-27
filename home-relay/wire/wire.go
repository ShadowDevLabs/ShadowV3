// Package wire is what the broker and a home computer say to each other: a yamux session inside one
// WebSocket, where each stream the broker opens starts with a dial request and gets one status byte back.
package wire

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"time"

	"github.com/coder/websocket"
	"github.com/hashicorp/yamux"
)

// Status bytes are SOCKS5 reply codes (RFC 1928), so the broker passes them to FinalWisp as they are.
const (
	OK          byte = 0
	Failed      byte = 1
	NotAllowed  byte = 2
	Unreachable byte = 4
	Refused     byte = 5
	TimedOut    byte = 6
)

// CloseReplaced: the same computer linked again somewhere else, so this link should stay down a while.
const CloseReplaced websocket.StatusCode = 4001

func Config() *yamux.Config {
	c := yamux.DefaultConfig()
	c.AcceptBacklog = 1024
	c.KeepAliveInterval = 15 * time.Second
	c.ConnectionWriteTimeout = 15 * time.Second
	c.MaxStreamWindowSize = 1 << 20 // about 160 Mbit/s per connection at 50 ms
	c.StreamOpenTimeout = 30 * time.Second
	c.LogOutput = io.Discard
	return c
}

// Conn is the WebSocket as one byte stream.
func Conn(ctx context.Context, ws *websocket.Conn) net.Conn {
	c := websocket.NetConn(ctx, ws, websocket.MessageBinary)
	ws.SetReadLimit(-1) // yamux has its own flow control
	return c
}

func WriteDial(w io.Writer, host string, port uint16) error {
	if len(host) == 0 || len(host) > 255 {
		return errors.New("bad host")
	}
	b := append([]byte{byte(len(host))}, host...)
	_, err := w.Write(binary.BigEndian.AppendUint16(b, port))
	return err
}

func ReadDial(r io.Reader) (host string, port uint16, err error) {
	var n [1]byte
	if _, err = io.ReadFull(r, n[:]); err != nil {
		return
	}
	b := make([]byte, int(n[0])+2)
	if _, err = io.ReadFull(r, b); err != nil {
		return
	}
	return string(b[:n[0]]), binary.BigEndian.Uint16(b[n[0]:]), nil
}

type halfCloser interface{ CloseWrite() error }

// closeWrite ends one direction. A yamux stream's Close only says "no more from me": reads go on.
func closeWrite(c net.Conn) {
	if h, ok := c.(halfCloser); ok {
		_ = h.CloseWrite()
	} else if _, ok := c.(*yamux.Stream); ok {
		_ = c.Close()
	}
}

// Splice copies both ways until both sides are done, or at once when either fails.
func Splice(a, b net.Conn) {
	done := make(chan error, 2)
	copyTo := func(dst, src net.Conn) {
		buf := make([]byte, 32<<10)
		// Hide ReaderFrom/WriterTo, which would ignore buf and allocate their own.
		_, err := io.CopyBuffer(struct{ io.Writer }{dst}, struct{ io.Reader }{src}, buf)
		closeWrite(dst)
		done <- err
	}
	go copyTo(a, b)
	go copyTo(b, a)
	if err := <-done; err != nil {
		Reset(a)
		Reset(b)
	}
	<-done
	_ = a.Close()
	_ = b.Close()
}

// Reset unblocks anything still reading or writing c.
func Reset(c net.Conn) {
	_ = c.SetDeadline(time.Now())
	_ = c.Close()
}
