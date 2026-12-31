// guest: Tailscale inside the DevOS helper app (helper/, ADR 0048), on the phone of someone the developer helps. It joins
// the developer's tailnet with the one-time key that came in the app, as a machine that only the developer's Mac may talk
// to, and passes the Mac's connections on to this phone's own wireless debugging on 127.0.0.1. The app starts it, sends
// commands on stdin and reads one JSON line per change from stdout, as the companion does with devos-tailnet.
//
// Three ports, for the Mac's tailnet address only:
//
//	5555  wireless debugging (adb), wherever Android has it now
//	5556  the port of an open "Pair with pairing code" box
//	5557  GET /: how this phone stands, as JSON. POST /end: the developer ends the session.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"tailscale.com/envknob"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsnet"
)

// Tag is what every such phone joins as. The access rules and devos-tailnet keep devices with it away from everything.
const Tag = "tag:devos-guest"

const (
	adbPort   = ":5555"
	pairPort  = ":5556"
	statePort = ":5557"
)

type event struct {
	Kind  string `json:"kind"` // state | use | log
	State string `json:"state,omitempty"`
	Msg   string `json:"msg,omitempty"`
	Open  int    `json:"open"` // use: connections from the Mac to wireless debugging now
}

type command struct {
	Cmd   string          `json:"cmd"` // join | ports | about | net | end
	Dir   string          `json:"dir"`
	Key   string          `json:"key"`
	Host  string          `json:"host"`
	Mac   string          `json:"mac"`     // the only address that is let in
	URL   string          `json:"control"` // tests: another control server
	Adb   int             `json:"adb"`
	Pair  int             `json:"pair"`
	About json.RawMessage `json:"about"`
}

var (
	mu    sync.Mutex
	ports command         // where wireless debugging is on this phone now (0: off)
	about json.RawMessage // the phone, in the app's words
	open  int
	outMu sync.Mutex
)

func emit(e event) {
	outMu.Lock()
	defer outMu.Unlock()
	b, _ := json.Marshal(e)
	os.Stdout.Write(append(b, '\n'))
}

func main() {
	envknob.SetNoLogsNoSupport() // nothing about this phone goes to Tailscale's log server
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(nil, 1<<20)
	var s *tsnet.Server
	for sc.Scan() {
		var c command
		if json.Unmarshal(sc.Bytes(), &c) != nil {
			continue
		}
		switch c.Cmd {
		case "join":
			if s == nil {
				s = join(c)
			}
		case "ports":
			mu.Lock()
			ports = c
			mu.Unlock()
		case "about":
			mu.Lock()
			about = c.About
			mu.Unlock()
		case "net": // another Wi-Fi: Android tells the app, not this process
			if s != nil {
				if m, ok := s.Sys().NetMon.GetOK(); ok {
					m.InjectEvent()
				}
			}
		case "end":
			end(s)
		}
	}
	// The app went away without ending the session (Android closed it): leave as it is, so it can go on without a new key.
	os.Exit(0)
}

// end leaves the tailnet for good: the machine is removed there, and its key is no use any more.
func end(s *tsnet.Server) {
	if s != nil {
		s.Close()
	}
	emit(event{Kind: "state", State: "ended"})
	os.Exit(0)
}

func join(c command) *tsnet.Server {
	fail := func(what string, err error) {
		emit(event{Kind: "state", State: "failed", Msg: strings.ReplaceAll(what+err.Error(), c.Key, "…")})
	}
	s := &tsnet.Server{
		Dir: c.Dir, Hostname: c.Host, AuthKey: c.Key, ControlURL: c.URL,
		Ephemeral:     true,          // gone from the tailnet when it ends, or an hour or so after it was last there
		AdvertiseTags: []string{Tag}, // a key that may not give the tag is refused: never one of the developer's own devices
		Logf:          func(string, ...any) {},
		UserLogf:      func(string, ...any) {}, // has the sign-in link in it, which is not for this phone
	}
	if err := s.Start(); err != nil {
		fail("", err)
		return s
	}
	serve := func(port string, f func(net.Listener)) bool {
		l, err := s.Listen("tcp", port)
		if err != nil {
			fail("listen: ", err)
			return false
		}
		go f(only(l, c.Mac))
		return true
	}
	if !serve(adbPort, func(l net.Listener) { forward(l, true, func() int { return ports.Adb }) }) ||
		!serve(pairPort, func(l net.Listener) { forward(l, false, func() int { return ports.Pair }) }) ||
		!serve(statePort, func(l net.Listener) { http.Serve(l, states(s)) }) {
		return s
	}
	go watch(s, c.Mac)
	return s
}

// watch says how joining goes, and whether the Mac is there.
func watch(s *tsnet.Server, mac string) {
	lc, err := s.LocalClient()
	if err != nil {
		emit(event{Kind: "state", State: "failed", Msg: err.Error()})
		return
	}
	last, since := event{}, time.Now()
	for ; ; time.Sleep(2 * time.Second) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		st, err := lc.Status(ctx)
		cancel()
		if err != nil {
			continue
		}
		if e := standing(st, mac, time.Since(since)); e != last {
			emit(e)
			last = e
		}
	}
}

func standing(st *ipnstate.Status, mac string, waited time.Duration) event {
	if st.BackendState == "Running" {
		for _, p := range st.Peer {
			for _, ip := range p.TailscaleIPs {
				if ip.String() == mac && p.Online {
					return event{Kind: "state", State: "joined"}
				}
			}
		}
		return event{Kind: "state", State: "joined", Msg: "their Mac isn't there"}
	}
	for _, h := range st.Health { // why it isn't let in: the key was used, has expired, may not give the tag
		if l := strings.ToLower(h); strings.Contains(l, "auth") || strings.Contains(l, "key") || strings.Contains(l, "tag") {
			return event{Kind: "state", State: "failed", Msg: h}
		}
	}
	if st.BackendState == "NeedsLogin" && waited > 20*time.Second {
		return event{Kind: "state", State: "failed", Msg: "the key in this app was not accepted"}
	}
	return event{Kind: "state", State: "joining"}
}

// fromMac is a listener that only the developer's Mac gets through, whatever the access rules say.
type fromMac struct {
	net.Listener
	mac string
}

func only(l net.Listener, mac string) net.Listener { return fromMac{l, mac} }

func (l fromMac) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if host, _, err := net.SplitHostPort(c.RemoteAddr().String()); err == nil && host == l.mac {
			return c, nil
		}
		c.Close()
	}
}

func forward(l net.Listener, counts bool, port func() int) {
	for {
		c, err := l.Accept()
		if err != nil {
			return
		}
		mu.Lock()
		p := port()
		mu.Unlock()
		go func() {
			defer c.Close()
			if p == 0 {
				return
			}
			t, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", p), 5*time.Second)
			if err != nil {
				return
			}
			defer t.Close()
			if counts {
				use(1)
				defer use(-1)
			}
			pipe(c, t)
		}()
	}
}

func use(n int) {
	mu.Lock()
	open += n
	now := open
	mu.Unlock()
	emit(event{Kind: "use", Open: now})
}

// pipe passes bytes both ways until either side closes.
func pipe(a, b net.Conn) {
	done := make(chan struct{}, 2)
	one := func(to, from net.Conn) { io.Copy(to, from); done <- struct{}{} }
	go one(a, b)
	go one(b, a)
	<-done
}

func states(s *tsnet.Server) http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"adb": ports.Adb != 0, "pair": ports.Pair != 0, "about": about})
	})
	m.HandleFunc("POST /end", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		go func() { time.Sleep(300 * time.Millisecond); end(s) }() // the answer goes out first
	})
	return m
}
