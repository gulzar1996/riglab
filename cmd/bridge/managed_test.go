package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coder/websocket"
)

const riglabSprite = "https://test.sprites.app"

func TestManagedAutoConnect(t *testing.T) {
	t.Setenv("RIG_SPRITE_ORIGIN", riglabSprite)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	_, subnet, _ := net.ParseCIDR("127.0.0.1/32")
	events := make(chan string, 10)
	h := hub{clients: make(map[chan []byte]bool), report: func(s string) { events <- s }}
	srv := httptest.NewUnstartedServer(nil)
	host := srv.Listener.Addr().String()
	srv.Config.Handler = h.managedInput(host, "127.0.0.1", subnet)
	srv.Start()
	defer srv.Close()
	dial := func(origin string) *websocket.Conn {
		t.Helper()
		c, _, err := websocket.Dial(ctx, "ws://"+host+"/input", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{origin}}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.CloseNow() })
		return c
	}
	check := func(want string) {
		t.Helper()
		select {
		case got := <-events:
			if got != want {
				t.Fatalf("got %q want %q", got, want)
			}
		case <-ctx.Done():
			t.Fatal("missing", want)
		}
	}
	c := dial("https://" + host)
	check("connected")
	if _, data, err := c.Read(ctx); err != nil || string(data) != "approved" {
		t.Fatal("legacy ready signal", err)
	}
	other := dial(riglabSprite)
	if _, _, err := other.Read(ctx); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatal("second connection", err)
	}
	h.disconnect()
	if _, _, err := c.Read(ctx); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatal("expected disconnect", err)
	}
	check("waiting")
	next := dial(riglabSprite)
	check("connected")
	next.CloseNow()
	check("waiting")
}

func TestManagedInputRestrictions(t *testing.T) {
	t.Setenv("RIG_SPRITE_ORIGIN", riglabSprite)
	_, network, _ := net.ParseCIDR("192.168.1.0/24")
	const host = "192.168.1.2:8443"
	for _, tc := range []struct{ peer, origin, server string }{
		{"192.168.1.4", "https://" + host, host},
		{"192.168.1.3", "https://other.example", host},
		{"192.168.1.3", riglabSprite + ".other.example", host},
		{"192.168.1.3", "https://other.sprites.app", host},
		{"192.168.1.4", riglabSprite, host},
		{"192.168.1.3", riglabSprite, "other.example"},
		{"192.168.1.3", "https://" + host, "other.example"},
	} {
		r := httptest.NewRequest("GET", "https://"+tc.server+"/input", nil)
		r.RemoteAddr = tc.peer + ":3000"
		r.Header.Set("Origin", tc.origin)
		w := httptest.NewRecorder()
		(&hub{}).managedInput(host, "192.168.1.3", network)(w, r)
		if w.Code != http.StatusForbidden {
			t.Errorf("%v returned %d", tc, w.Code)
		}
	}
}

func TestManagedNoSpriteConfigured(t *testing.T) {
	t.Setenv("RIG_SPRITE_ORIGIN", "")
	_, network, _ := net.ParseCIDR("192.168.1.0/24")
	const host = "192.168.1.2:8443"
	handler := (&hub{}).managedInput(host, "192.168.1.3", network)
	for _, origin := range []string{"", riglabSprite} {
		r := httptest.NewRequest("GET", "https://"+host+"/input", nil)
		r.RemoteAddr = "192.168.1.3:3000"
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		handler(w, r)
		if w.Code != http.StatusForbidden {
			t.Errorf("origin %q returned %d", origin, w.Code)
		}
	}
}
