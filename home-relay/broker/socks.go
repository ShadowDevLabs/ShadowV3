package main

import (
	"bufio"
	"crypto/subtle"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"strings"
	"time"

	"shadow/home-relay/wire"
)

// The SOCKS5 server every FinalWisp here uses as its --upstream. The user name says whose computer.
func (b *broker) serveSocks() {
	for {
		c, err := b.socks.Accept()
		if errors.Is(err, net.ErrClosed) {
			return
		}
		if err != nil {
			time.Sleep(50 * time.Millisecond) // out of file descriptors, most likely
			continue
		}
		go b.socksConn(c)
	}
}

type buffered struct {
	*net.TCPConn
	r *bufio.Reader
}

func (b buffered) Read(p []byte) (int, error) { return b.r.Read(p) }

func (b *broker) socksConn(c net.Conn) {
	_ = c.SetDeadline(time.Now().Add(30 * time.Second))
	conn := buffered{c.(*net.TCPConn), bufio.NewReader(c)}
	link, host, port, err := b.socksRequest(conn)
	if err != nil {
		_ = c.Close()
		return
	}
	reply := func(code byte) error {
		_, err := c.Write([]byte{5, code, 0, 1, 0, 0, 0, 0, 0, 0})
		return err
	}
	stream, code := link.dial(host, port)
	if code != wire.OK {
		_ = reply(code)
		_ = c.Close()
		return
	}
	if reply(wire.OK) != nil {
		wire.Reset(stream)
		_ = c.Close()
		return
	}
	_ = c.SetDeadline(time.Time{})
	wire.Splice(conn, stream)
}

func (b *broker) socksRequest(c buffered) (l *link, host string, port uint16, err error) {
	bad := errors.New("bad socks request")
	head := make([]byte, 2)
	if _, err = io.ReadFull(c, head); err != nil || head[0] != 5 {
		return nil, "", 0, bad
	}
	if _, err = io.CopyN(io.Discard, c, int64(head[1])); err != nil {
		return
	}
	if _, err = c.Write([]byte{5, 2}); err != nil {
		return
	}
	field := func() (string, error) {
		n, err := c.r.ReadByte()
		if err != nil {
			return "", err
		}
		v := make([]byte, n)
		_, err = io.ReadFull(c, v)
		return string(v), err
	}
	if v, e := c.r.ReadByte(); e != nil || v != 1 {
		return nil, "", 0, bad
	}
	user, e1 := field()
	pass, e2 := field()
	if e1 != nil || e2 != nil {
		return nil, "", 0, bad
	}
	b.mu.Lock()
	l = b.links[user]
	w := b.wisps[user]
	b.mu.Unlock()
	if w == nil || subtle.ConstantTimeCompare([]byte(pass), []byte(w.password)) != 1 {
		_, _ = c.Write([]byte{1, 1})
		return nil, "", 0, bad
	}
	if _, err = c.Write([]byte{1, 0}); err != nil {
		return
	}
	req := make([]byte, 4)
	if _, err = io.ReadFull(c, req); err != nil || req[0] != 5 || req[1] != 1 {
		return nil, "", 0, bad
	}
	switch req[3] {
	case 1, 4:
		ip := make([]byte, map[byte]int{1: 4, 4: 16}[req[3]])
		if _, err = io.ReadFull(c, ip); err != nil {
			return
		}
		host = net.IP(ip).String()
	case 3:
		if host, err = field(); err != nil {
			return
		}
		host = strings.TrimSuffix(host, ".")
	default:
		return nil, "", 0, bad
	}
	p := make([]byte, 2)
	if _, err = io.ReadFull(c, p); err != nil {
		return
	}
	if l == nil {
		_, _ = c.Write([]byte{5, wire.Failed, 0, 1, 0, 0, 0, 0, 0, 0})
		return nil, "", 0, errors.New("that computer is offline")
	}
	return l, host, binary.BigEndian.Uint16(p), nil
}
