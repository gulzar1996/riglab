package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestManagedApproval(t *testing.T) {
	for _, action := range []string{"reject", "expire", "approve", "abandon"} {
		t.Run(action, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			defer cancel()
			_, subnet, _ := net.ParseCIDR("127.0.0.1/32")
			events := make(chan string, 10)
			h := hub{clients: make(map[chan []byte]bool), report: func(s string) { events <- s }}
			srv := httptest.NewUnstartedServer(nil)
			host := srv.Listener.Addr().String()
			wait := time.Minute
			if action == "expire" {
				wait = 100 * time.Millisecond
			}
			srv.Config.Handler = h.paired(host, subnet, wait)
			srv.Start()
			defer srv.Close()
			dial := func(origin string) *websocket.Conn {
				c, _, e := websocket.Dial(ctx, "ws://"+host+"/input", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{origin}}})
				if e != nil {
					t.Fatal(e)
				}
				t.Cleanup(func() { c.CloseNow() })
				return c
			}
			c := dial("https://" + host)
			_, msg, e := c.Read(ctx)
			if e != nil || !strings.HasPrefix(string(msg), "pending ") || len(msg) != 14 {
				t.Fatalf("challenge %q: %v", msg, e)
			}
			check := func(want string) {
				select {
				case got := <-events:
					if got != want {
						t.Fatalf("got %q want %q", got, want)
					}
				case <-ctx.Done():
					t.Fatal("missing", want)
				}
			}
			check(string(msg))
			code := string(msg[8:])
			h.decide("approve wrong")
			switch action {
			case "approve":
				other := dial("https://" + host)
				if _, _, e := other.Read(ctx); websocket.CloseStatus(e) != websocket.StatusPolicyViolation {
					t.Fatal("second connection", e)
				}
				h.decide("approve " + code)
				if _, data, e := c.Read(ctx); e != nil || string(data) != "approved" {
					t.Fatal(e)
				}
				check("connected")
				h.decide("disconnect")
			case "reject":
				h.decide("reject " + code)
			case "abandon":
				c.CloseNow()
				check("waiting")
				return
			}
			if _, _, e := c.Read(ctx); websocket.CloseStatus(e) != websocket.StatusPolicyViolation {
				t.Fatal("expected disconnect", e)
			}
			check("waiting")
		})
	}
}
