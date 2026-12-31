// Phones of people the developer helps (ADR 0048) join the tailnet as machines with the tag "tag:devos-guest". The Mac
// connects to them, never the other way round: whatever Tailscale's access rules say, nothing here answers such a phone.
// The rules are the developer's to set; whether they let such a phone reach this Mac is looked at and told.
package main

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"sort"
	"strings"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

const guestTag = "tag:devos-guest" // as in guest/main.go

type guest struct {
	Host   string `json:"host"` // devos-guest-<session>
	IP     string `json:"ip"`
	Online bool   `json:"online"`
}

func isGuest(s *tsnet.Server, c net.Conn) bool {
	lc, err := s.LocalClient()
	if err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	w, err := lc.WhoIs(ctx, c.RemoteAddr().String())
	return err == nil && w.Node != nil && slices.Contains(w.Node.Tags, guestTag)
}

var (
	lastGuests string
	open       bool
	openAt     time.Time
)

// tellGuests reports the phones there are and what the access rules allow them, when either changes.
func tellGuests(lc *local.Client, st *ipnstate.Status) {
	var gs []guest
	var theirs []netip.Addr
	taken := map[netip.Addr]bool{}
	for _, p := range st.Peer {
		tagged := p.Tags != nil && slices.Contains(p.Tags.AsSlice(), guestTag)
		for _, ip := range p.TailscaleIPs {
			taken[ip] = true
			if tagged && ip.Is4() {
				gs = append(gs, guest{Host: p.HostName, IP: ip.String(), Online: p.Online})
				theirs = append(theirs, ip)
			}
		}
	}
	sort.Slice(gs, func(i, j int) bool { return gs[i].IP < gs[j].IP })
	if len(theirs) == 0 { // nobody yet: would a device that isn't one of today's get in?
		for ip := netip.MustParseAddr("100.101.102.103"); ; ip = ip.Next() {
			if !taken[ip] && !slices.Contains(st.TailscaleIPs, ip) {
				theirs = append(theirs, ip)
				break
			}
		}
	}
	if time.Since(openAt) > 8*time.Second {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if rules, err := lc.DebugPacketFilterRules(ctx); err == nil {
			open, openAt = letIn(rules, theirs), time.Now()
		}
		cancel()
	}
	if openAt.IsZero() {
		return
	}
	if now := fmt.Sprint(gs, open); now != lastGuests {
		emit(event{Kind: "guests", Guests: gs, Open: open})
		lastGuests = now
	}
}

// letIn reports whether the access rules, as Tailscale sent them to this machine, let any of these addresses reach it.
func letIn(rules []tailcfg.FilterRule, who []netip.Addr) bool {
	for _, r := range rules {
		if len(r.DstPorts) == 0 { // a capability, not a way in
			continue
		}
		for _, src := range r.SrcIPs {
			for _, ip := range who {
				if covers(src, ip) {
					return true
				}
			}
		}
	}
	return false
}

// covers: "*", an address, a prefix or a range "a-b".
func covers(src string, ip netip.Addr) bool {
	if src == "*" {
		return true
	}
	if p, err := netip.ParsePrefix(src); err == nil {
		return p.Contains(ip)
	}
	if a, err := netip.ParseAddr(src); err == nil {
		return a == ip
	}
	from, to, ok := strings.Cut(src, "-")
	a, errA := netip.ParseAddr(from)
	b, errB := netip.ParseAddr(to)
	return ok && errA == nil && errB == nil && a.Compare(ip) <= 0 && ip.Compare(b) <= 0
}
