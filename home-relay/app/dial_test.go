package main

import (
	"context"
	"net/netip"
	"testing"

	"shadow/home-relay/wire"
)

func TestOnlyThePublicInternet(t *testing.T) {
	g := &guard{}
	g.setPublic("8.8.4.4")
	for ip, ok := range map[string]bool{
		"1.1.1.1": true, "8.8.8.8": true, "2606:4700:4700::1111": true, "::ffff:1.1.1.1": true, "64:ff9b::101:101": true,
		"127.0.0.1": false, "10.1.2.3": false, "192.168.1.1": false, "172.31.0.1": false, "169.254.169.254": false,
		"100.64.0.1": false, "0.0.0.0": false, "224.0.0.1": false, "255.255.255.255": false, "8.8.4.4": false,
		"::1": false, "::": false, "fe80::1": false, "fd00::1": false, "ff02::1": false, "::ffff:192.168.1.1": false,
		"64:ff9b::c0a8:101": false, "2002:c0a8:101::1": false, "2001:0:1::1": false,
	} {
		if got := g.check(netip.MustParseAddr(ip)) == nil; got != ok {
			t.Errorf("%s: allowed=%v, want %v", ip, got, ok)
		}
	}
	g.setPublic("2606:1111:2222:3333::5")
	if g.check(netip.MustParseAddr("2606:1111:2222:3333::99")) == nil {
		t.Error("another device on the home's /64 was allowed")
	}
}

func TestNamesThatPointHome(t *testing.T) {
	g := &guard{}
	for _, host := range []string{"localhost", "127.0.0.1", "::1"} {
		if _, code := g.dial(context.Background(), host, 80); code == wire.OK {
			t.Errorf("connected to %s", host)
		}
	}
	if _, code := g.dial(context.Background(), "1.1.1.1", 25); code != wire.NotAllowed {
		t.Error("port 25 was not refused")
	}
}

func TestCodeInName(t *testing.T) {
	for name, want := range map[string]string{
		"ShadowRelay-abcdefgh27.exe": "abcdefgh27", "ShadowRelay-abcdefgh27 (1).exe": "abcdefgh27",
		"shadowrelay-ABCDEFGH27(2).exe": "abcdefgh27", "ShadowRelay.exe": "", "ShadowRelay-abc.exe": "", "ShadowRelay-abcdefgh27x.exe": "",
	} {
		if got := findCode(nil, "/tmp/"+name); got != want {
			t.Errorf("%s: %q", name, got)
		}
	}
	if findCode([]string{" ABCDEFGH27 "}, "x") != "abcdefgh27" {
		t.Error("typed code")
	}
}
