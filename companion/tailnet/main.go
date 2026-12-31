// devos-tailnet: the companion's own Tailscale machine (ADR 0014). It joins the developer's Tailscale network
// as "devos" with Tailscale's tsnet library, so the Mac needs no Tailscale app, and forwards every tailnet
// connection on DEVOS_NET_PORT to the companion on 127.0.0.1. The companion starts it and reads one JSON line
// per change from stdout; it exits when its stdin closes (the companion stopped).
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"tailscale.com/tsnet"
)

type event struct {
	Kind    string `json:"kind"` // state | log | error
	State   string `json:"state,omitempty"`
	IP      string `json:"ip,omitempty"`
	DNS     string `json:"dns,omitempty"`
	AuthURL string `json:"auth_url,omitempty"`
	Msg     string `json:"msg,omitempty"`
	ID      string `json:"id,omitempty"`    // dial: the request it answers
	Local   string `json:"local,omitempty"` // dial: where on 127.0.0.1 the link listens
	// guests: other people's phones on the tailnet now (guests.go), and whether the access rules let them reach this Mac.
	Guests []guest `json:"guests,omitempty"`
	Open   bool    `json:"open,omitempty"`
}

var outMu sync.Mutex

func emit(e event) {
	outMu.Lock()
	defer outMu.Unlock()
	b, _ := json.Marshal(e)
	os.Stdout.Write(append(b, '\n'))
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

var loginURL = regexp.MustCompile(`https://login\.tailscale\.com/\S+`)

func main() {
	dir := os.Getenv("DEVOS_NET_DIR")
	if dir == "" {
		emit(event{Kind: "error", Msg: "DEVOS_NET_DIR is not set"})
		os.Exit(2)
	}
	port := env("DEVOS_NET_PORT", "8790")
	target := env("DEVOS_NET_TARGET", "127.0.0.1:"+port)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		emit(event{Kind: "error", Msg: err.Error()})
		os.Exit(2)
	}

	var lastURL string
	var urlMu sync.Mutex
	s := &tsnet.Server{
		Dir:      dir,
		Hostname: env("DEVOS_NET_HOSTNAME", "devos"),
		Logf:     func(string, ...any) {}, // backend chatter
		UserLogf: func(f string, a ...any) {
			msg := fmt.Sprintf(f, a...)
			if u := loginURL.FindString(msg); u != "" {
				urlMu.Lock()
				lastURL = strings.TrimRight(u, ".,)")
				urlMu.Unlock()
			}
			emit(event{Kind: "log", Msg: msg})
		},
	}

	// The companion owns this process: commands come on stdin, one JSON line each, and when it goes away (EOF), so
	// do we. {"cmd":"dial","id":"..","remote":"100.x.y.z:port"}: a link out to a device on the tailnet (2026-12-18,
	// spike 12: adb to the phone for flutter run), listening on 127.0.0.1 only. {"cmd":"undial","id":".."} closes it.
	go func() {
		sc := bufio.NewScanner(os.Stdin)
		for sc.Scan() {
			var c struct {
				Cmd, ID, Remote string
				Port            int // dial: the local port to listen on (0: any); the same port keeps adb's serial
			}
			if json.Unmarshal(sc.Bytes(), &c) != nil {
				continue
			}
			switch c.Cmd {
			case "dial":
				go dialOut(s, c.ID, c.Remote, c.Port)
			case "undial":
				dialMu.Lock()
				if l := dials[c.ID]; l != nil {
					l.Close()
					delete(dials, c.ID)
				}
				dialMu.Unlock()
			}
		}
		s.Close()
		os.Exit(0)
	}()

	if err := s.Start(); err != nil {
		emit(event{Kind: "error", Msg: "start: " + err.Error()})
		os.Exit(1)
	}
	ln, err := s.Listen("tcp", ":"+port)
	if err != nil {
		emit(event{Kind: "error", Msg: "listen: " + err.Error()})
		os.Exit(1)
	}

	// Report state changes: NeedsLogin (with the sign-in link), Starting, Running (with the address), ...
	go func() {
		lc, err := s.LocalClient()
		if err != nil {
			emit(event{Kind: "error", Msg: "local client: " + err.Error()})
			return
		}
		var last event
		lastPeers := ""
		for {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			st, err := lc.Status(ctx)
			cancel()
			if err == nil {
				e := event{Kind: "state", State: st.BackendState, AuthURL: st.AuthURL}
				if e.AuthURL == "" && st.BackendState == "NeedsLogin" {
					urlMu.Lock()
					e.AuthURL = lastURL
					urlMu.Unlock()
				}
				if st.BackendState == "Running" {
					e.AuthURL = ""
					for _, ip := range st.TailscaleIPs {
						if ip.Is4() {
							e.IP = ip.String()
						}
					}
					if st.Self != nil {
						e.DNS = strings.TrimSuffix(st.Self.DNSName, ".")
					}
				}
				if e.State != last.State || e.IP != last.IP || e.DNS != last.DNS || e.AuthURL != last.AuthURL {
					emit(e)
					last = e
				}
				if st.BackendState == "Running" {
					tellGuests(lc, st)
				}
				// The other devices it sees, logged when that changes (2026-12-23: the phone was stuck on
				// "Connecting" and there was no way to tell from the Mac whether the tailnet saw it at all).
				var ps []string
				for _, p := range st.Peer {
					how := "offline"
					if p.Online {
						how = "online"
					}
					if p.CurAddr != "" {
						how += ", direct"
					} else if p.Active && p.Relay != "" {
						how += ", through relay " + p.Relay
					}
					ps = append(ps, fmt.Sprintf("%s (%s): %s", p.HostName, p.OS, how))
				}
				sort.Strings(ps)
				if j := strings.Join(ps, "; "); j != lastPeers {
					emit(event{Kind: "log", Msg: "devices: " + j})
					lastPeers = j
				}
			}
			time.Sleep(2 * time.Second)
		}
	}()

	// More ports, each to the same port on 127.0.0.1 (the companion's previews, 2026-12-18).
	for _, p := range strings.Split(os.Getenv("DEVOS_NET_EXTRA_PORTS"), ",") {
		p = strings.TrimSpace(p)
		if p == "" || p == port {
			continue
		}
		xl, err := s.Listen("tcp", ":"+p)
		if err != nil {
			emit(event{Kind: "error", Msg: "listen " + p + ": " + err.Error()})
			continue
		}
		go func(l net.Listener, t string) {
			for {
				c, err := l.Accept()
				if err != nil {
					return
				}
				go forward(s, c, t)
			}
		}(xl, "127.0.0.1:"+p)
	}

	for {
		c, err := ln.Accept()
		if err != nil {
			emit(event{Kind: "error", Msg: "accept: " + err.Error()})
			os.Exit(1)
		}
		go forward(s, c, target)
	}
}

var (
	dialMu sync.Mutex
	dials  = map[string]net.Listener{}
	// Only devices on the tailnet: Tailscale's IPv4 range and IPv6 prefix.
	tailnet4 = mustCIDR("100.64.0.0/10")
	tailnet6 = mustCIDR("fd7a:115c:a1e0::/48")
)

func mustCIDR(s string) *net.IPNet { _, n, _ := net.ParseCIDR(s); return n }

// dialOut listens on a free port on 127.0.0.1 and pipes each connection to remote, a device on the tailnet.
func dialOut(s *tsnet.Server, id, remote string, port int) {
	host, _, err := net.SplitHostPort(remote)
	ip := net.ParseIP(host)
	if err != nil || ip == nil || !(tailnet4.Contains(ip) || tailnet6.Contains(ip)) {
		emit(event{Kind: "dial", ID: id, Msg: "only tailnet addresses (100.64.0.0/10, fd7a:115c:a1e0::/48)"})
		return
	}
	dialMu.Lock()
	if old := dials[id]; old != nil { // a new dial replaces the old link (and frees its port first)
		old.Close()
		delete(dials, id)
	}
	l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err == nil {
		dials[id] = l
	}
	dialMu.Unlock()
	if err != nil {
		emit(event{Kind: "dial", ID: id, Msg: err.Error()})
		return
	}
	emit(event{Kind: "dial", ID: id, Local: l.Addr().String()})
	for {
		c, err := l.Accept()
		if err != nil {
			return
		}
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			t, err := s.Dial(ctx, "tcp", remote)
			cancel()
			if err != nil {
				emit(event{Kind: "log", Msg: "dial " + remote + ": " + err.Error()})
				c.Close()
				return
			}
			pipe(c, t)
		}()
	}
}

// forward pipes one tailnet connection to the companion, both ways, until either side closes. Never one from somebody
// else's phone (guests.go).
func forward(s *tsnet.Server, c net.Conn, target string) {
	if isGuest(s, c) {
		emit(event{Kind: "log", Msg: "refused a connection from " + c.RemoteAddr().String() + ": somebody else's phone"})
		c.Close()
		return
	}
	t, err := net.DialTimeout("tcp", target, 5*time.Second)
	if err != nil {
		c.Close()
		return
	}
	pipe(c, t)
}

func pipe(c, t net.Conn) {
	defer c.Close()
	defer t.Close()
	done := make(chan struct{}, 2)
	go func() {
		io.Copy(t, c)
		if tc, ok := t.(interface{ CloseWrite() error }); ok {
			tc.CloseWrite()
		}
		done <- struct{}{}
	}()
	go func() {
		io.Copy(c, t)
		if cw, ok := c.(interface{ CloseWrite() error }); ok {
			cw.CloseWrite()
		}
		done <- struct{}{}
	}()
	<-done
	select { // give the other direction a moment to finish, then close both
	case <-done:
	case <-time.After(10 * time.Second):
	}
}
