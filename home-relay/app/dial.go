package main

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strconv"
	"sync"
	"syscall"
	"time"

	"shadow/home-relay/wire"
)

// Whoever is signed in to the Shadow account can browse through this computer, so it only ever
// connects to the public internet: never to this computer, the router or anything else at home.
var errPrivate = errors.New("not on the public internet")

var blocked = func() (list []netip.Prefix) {
	for _, p := range []string{
		"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24",
		"192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
	} {
		list = append(list, netip.MustParsePrefix(p))
	}
	return
}()

var (
	globalV6  = netip.MustParsePrefix("2000::/3")
	sixToFour = netip.MustParsePrefix("2002::/16")
	teredo    = netip.MustParsePrefix("2001::/32")
	docsV6    = netip.MustParsePrefix("2001:db8::/32")
	nat64     = netip.MustParsePrefix("64:ff9b::/96")
)

type guard struct {
	mu     sync.Mutex
	public netip.Addr     // this network's public address, as Shadow sees it
	local  []netip.Prefix // networks this computer is on
	read   time.Time
	allow  func(netip.Addr) bool // tests only
}

func (g *guard) setPublic(ip string) {
	addr, _ := netip.ParseAddr(ip)
	g.mu.Lock()
	g.public = addr.Unmap()
	g.mu.Unlock()
}

func localNetworks() (list []netip.Prefix) {
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		p, err := netip.ParsePrefix(a.String())
		if err != nil {
			continue
		}
		p = netip.PrefixFrom(p.Addr().Unmap(), p.Bits())
		if p.Addr().Is6() && p.Bits() > 64 {
			p = netip.PrefixFrom(p.Addr(), 64) // the rest of the home shares its /64
		}
		list = append(list, p.Masked())
	}
	return
}

func (g *guard) check(ip netip.Addr) error {
	ip = ip.Unmap().WithZone("")
	if g.allow != nil && g.allow(ip) {
		return nil
	}
	if ip.Is6() {
		if nat64.Contains(ip) { // an IPv4 address in IPv6 clothing, on IPv6-only networks
			b := ip.As16()
			return g.check(netip.AddrFrom4([4]byte(b[12:])))
		}
		if !globalV6.Contains(ip) || sixToFour.Contains(ip) || teredo.Contains(ip) || docsV6.Contains(ip) {
			return errPrivate
		}
	}
	for _, p := range blocked {
		if p.Contains(ip) {
			return errPrivate
		}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if time.Since(g.read) > 30*time.Second {
		g.local, g.read = localNetworks(), time.Now()
	}
	for _, p := range g.local {
		if p.Contains(ip) {
			return errPrivate
		}
	}
	if g.public.IsValid() && (g.public == ip || g.public.Is6() && netip.PrefixFrom(g.public, 64).Contains(ip)) {
		return errPrivate
	}
	return nil
}

// dial resolves host here and connects. The address is checked as the socket connects, so a name
// can't pass as public and then turn into a private address.
func (g *guard) dial(ctx context.Context, host string, port uint16) (net.Conn, byte) {
	if port == 25 || port == 0 {
		return nil, wire.NotAllowed
	}
	d := net.Dialer{
		Timeout: 10 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			to, err := netip.ParseAddrPort(address)
			if err != nil {
				return err
			}
			return g.check(to.Addr())
		},
	}
	target := net.JoinHostPort(host, strconv.Itoa(int(port)))
	// IPv4 first: sites that tie a sign-in to one address break when requests alternate families.
	conn, err := d.DialContext(ctx, "tcp4", target)
	if err != nil && !errors.Is(err, errPrivate) {
		if six, err6 := d.DialContext(ctx, "tcp6", target); err6 == nil {
			conn, err = six, nil
		}
	}
	if err == nil {
		return conn, wire.OK
	}
	var timeout net.Error
	switch {
	case errors.Is(err, errPrivate):
		return nil, wire.NotAllowed
	case refused(err):
		return nil, wire.Refused
	case errors.As(err, &timeout) && timeout.Timeout():
		return nil, wire.TimedOut
	}
	return nil, wire.Unreachable
}
