// testnet: a tailnet of its own on this Mac, for trying the helper app without Tailscale's servers or a real key
// (companion/scripts/guest-test.ts, guest-emulator-test.ts). Tailscale's own test control server and a relay, on
// 127.0.0.1 only. Prints its addresses as one JSON line; ends when its stdin closes. Not part of DevOS itself.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"

	"tailscale.com/derp/derpserver"
	"tailscale.com/tailcfg"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/key"
)

func main() {
	quiet := func(string, ...any) {}
	d := derpserver.New(key.NewNode(), quiet)
	relay := httptest.NewUnstartedServer(derpserver.Handler(d))
	relay.StartTLS()
	c := &testcontrol.Server{
		Logf:           quiet,
		RequireAuthKey: os.Getenv("TESTNET_KEY"),
		TagOwners:      map[string][]string{}, // devices get the tags they ask for
		AllOnline:      true,
		DERPMap: &tailcfg.DERPMap{OmitDefaultRegions: true, Regions: map[tailcfg.DERPRegionID]*tailcfg.DERPRegion{1: {
			RegionID: 1, RegionCode: "test", Nodes: []*tailcfg.DERPNode{{
				Name: "t1", RegionID: 1, HostName: "127.0.0.1", IPv4: "127.0.0.1", IPv6: "none", STUNPort: -1,
				DERPPort: relay.Listener.Addr().(*net.TCPAddr).Port, InsecureForTests: true,
			}},
		}}},
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	c.ExplicitBaseURL = "http://" + l.Addr().String()
	go http.Serve(l, c)
	json.NewEncoder(os.Stdout).Encode(map[string]any{
		"control": c.ExplicitBaseURL,
		"ports":   []int{l.Addr().(*net.TCPAddr).Port, relay.Listener.Addr().(*net.TCPAddr).Port}, // an emulator needs both (adb reverse)
	})
	io.Copy(io.Discard, os.Stdin)
}
