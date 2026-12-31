package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestRelay(t *testing.T) {
	h := &hub{clients: make(map[chan []byte]bool)}
	m := http.NewServeMux()
	const site = "https://test.sprites.app"
	m.HandleFunc("/input", h.input("127.0.0.1", map[string]bool{site: true}))
	m.HandleFunc("/gamepad", h.output)
	s := httptest.NewServer(m)
	defer s.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	dial := func(path, origin string, allowed bool) *websocket.Conn {
		t.Helper()
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(s.URL, "http")+path, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{origin}}})
		if (err == nil) != allowed {
			t.Fatalf("dial %s: %v", path, err)
		}
		if c != nil {
			t.Cleanup(func() { c.CloseNow() })
		}
		return c
	}
	dial("/input", "https://other.example", false)
	dial("/gamepad", site, false)
	out := dial("/gamepad", extension, true)
	in := dial("/input", site, true)
	dial("/input", site, false)
	f := frame{WASD: true, Model: "1", Axes: []float64{-.5, 0, 0, 0}, Buttons: make([]float64, 17), Controls: []control{{"brake", 6, .4}}}
	check := func(want string) {
		t.Helper()
		_, data, err := out.Read(ctx)
		if err != nil || string(data) != want {
			t.Fatalf("read %s: %v", data, err)
		}
	}
	check("null")
	data, _ := json.Marshal(f)
	if err := in.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatal(err)
	}
	f.Origin = site
	expected, _ := json.Marshal(f)
	check(string(expected))
	if err := out.Write(ctx, websocket.MessageText, []byte("false")); err != nil {
		t.Fatal(err)
	}
	if _, mode, err := in.Read(ctx); err != nil || string(mode) != "false" {
		t.Fatalf("mode %q: %v", mode, err)
	}
	check("null")
	f.Buttons[0] = 2
	if valid(f) {
		t.Fatal("invalid button")
	}
}
