package main

import (
	"net/netip"
	"testing"

	"tailscale.com/tailcfg"
)

func TestLetIn(t *testing.T) {
	who := []netip.Addr{netip.MustParseAddr("100.101.102.103")}
	any := []tailcfg.NetPortRange{{IP: "*", Ports: tailcfg.PortRangeAny}}
	for _, c := range []struct {
		name string
		src  []string
		dst  []tailcfg.NetPortRange
		want bool
	}{
		{"every device to every device", []string{"*"}, any, true},
		{"the tailnet's whole range", []string{"fd7a:115c:a1e0::/48", "100.64.0.0/10"}, any, true},
		{"a range of addresses", []string{"100.115.94.0-100.127.255.255", "100.64.0.0-100.115.91.255"}, any, true},
		{"only the developer's own devices", []string{"100.110.193.15", "100.95.158.70/32", "fd7a:115c:a1e0::1"}, any, false},
		{"a capability opens nothing", []string{"*"}, nil, false},
		{"something unknown", []string{"cap:x", ""}, any, false},
	} {
		if got := letIn([]tailcfg.FilterRule{{SrcIPs: c.src, DstPorts: c.dst}}, who); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}
