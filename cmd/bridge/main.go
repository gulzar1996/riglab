// Command bridge relays one Quest's current controls to the local Chrome extension.
package main

import (
	"byo-rig/internal/lantls"
	"context"
	"encoding/json"
	"github.com/coder/websocket"
	"log"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

const extension = "chrome-extension://cohoeibinfbmflmpmjdehmgkjadelhdm"
const stale = 250 * time.Millisecond

type control struct {
	ID     string  `json:"id"`
	Button int     `json:"button"`
	Value  float64 `json:"value"`
}
type frame struct {
	Origin   string    `json:"origin,omitempty"`
	Arcade   bool      `json:"arcade,omitempty"`
	WASD     bool      `json:"wasd"`
	Model    string    `json:"model"`
	Axes     []float64 `json:"axes"`
	Buttons  []float64 `json:"buttons"`
	Controls []control `json:"controls"`
}

var validID = regexp.MustCompile("^[a-zA-Z][a-zA-Z0-9_-]{0,31}$")

func valid(f frame) bool {
	if len(f.Model) == 0 || len(f.Model) > 96 || len(f.Axes) != 4 || len(f.Buttons) != 17 || len(f.Controls) > 128 {
		return false
	}
	for _, a := range f.Axes {
		if a < -1 || a > 1 {
			return false
		}
	}
	for _, b := range f.Buttons {
		if b < 0 || b > 1 {
			return false
		}
	}
	for _, c := range f.Controls {
		if !validID.MatchString(c.ID) || c.Button < 0 || c.Button > 16 || c.Value < 0 || c.Value > 1 {
			return false
		}
	}
	return true
}

type hub struct {
	mu      sync.Mutex
	active  bool
	clients map[chan []byte]bool
	quest   *websocket.Conn
	report  func(string)
}

func (h *hub) send(data []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.clients {
		select {
		case <-ch:
		default:
		}
		ch <- data
	}
}

// Exact origin checks precede both upgrades, including scheme and port.
func upgrade(w http.ResponseWriter, r *http.Request) *websocket.Conn {
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return nil
	}
	return c
}
func (h *hub) input(peer string, origins map[string]bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !origins[r.Header.Get("Origin")] || !strings.HasPrefix(r.RemoteAddr, peer+":") {
			http.Error(w, "Forbidden", 403)
			return
		}
		h.mu.Lock()
		if h.active {
			h.mu.Unlock()
			http.Error(w, "Busy", 409)
			return
		}
		h.active = true
		h.mu.Unlock()
		defer func() {
			h.send([]byte("null"))
			h.mu.Lock()
			h.quest = nil
			h.active = false
			h.mu.Unlock()
		}()
		c := upgrade(w, r)
		if c == nil {
			return
		}
		defer c.CloseNow()
		h.mu.Lock()
		h.quest = c
		h.mu.Unlock()
		h.relay(r, c)
	}
}
func (h *hub) relay(r *http.Request, c *websocket.Conn) {
	c.SetReadLimit(16384)
	// Quest connects before the browser prompts for immersive session access.
	timeout := 30 * time.Second
	for {
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		timeout = 2 * time.Second
		_, data, err := c.Read(ctx)
		cancel()
		if err != nil {
			return
		}
		if !h.forward(data, r.Header.Get("Origin")) {
			return
		}
	}
}
func (h *hub) forward(data []byte, origin string) bool {
	var f frame
	if json.Unmarshal(data, &f) != nil || !valid(f) {
		return false
	}
	// Use the checked handshake origin, ignoring any value in the packet.
	f.Origin = origin
	safe, _ := json.Marshal(f)
	h.send(safe)
	return true
}
func (h *hub) output(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Origin") != extension {
		http.Error(w, "Forbidden", 403)
		return
	}
	c := upgrade(w, r)
	if c == nil {
		return
	}
	defer c.CloseNow()
	// Only the local extension can request a mode change. Quest echoes
	// the effective mode in its next full input frame.
	ctx, cancelRead := context.WithCancel(r.Context())
	defer cancelRead()
	c.SetReadLimit(8)
	go func() {
		defer cancelRead()
		for {
			_, data, err := c.Read(ctx)
			if err != nil || (string(data) != "true" && string(data) != "false") {
				return
			}
			h.mu.Lock()
			quest := h.quest
			h.mu.Unlock()
			if quest != nil {
				write, cancel := context.WithTimeout(ctx, stale)
				err = quest.Write(write, websocket.MessageText, data)
				cancel()
				if err != nil {
					return
				}
			}
		}
	}()
	ch := make(chan []byte, 1)
	h.mu.Lock()
	h.clients[ch] = true
	if h.report != nil {
		h.report("extension")
	}
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.clients, ch)
		if h.report != nil && len(h.clients) == 0 {
			h.report("no-extension")
		}
		h.mu.Unlock()
	}()
	timer := time.NewTimer(stale)
	defer timer.Stop()
	for {
		var data []byte
		select {
		case <-ctx.Done():
			return
		case data = <-ch:
			timer.Reset(stale)
		case <-timer.C:
			data = []byte("null")
			timer.Reset(15 * time.Second)
		}
		write, cancel := context.WithTimeout(ctx, stale)
		err := c.Write(write, websocket.MessageText, data)
		cancel()
		if err != nil {
			return
		}
	}
}
func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}
func main() {
	if len(os.Args) == 3 && os.Args[1] == "-managed" {
		managed(os.Args[2])
		return
	}
	ip := env("RIG_MAC_IP", "192.168.178.27")
	peer := env("RIG_HEADSET_IP", "192.168.178.252")
	origins := map[string]bool{"https://" + ip + ":8443": true, "http://localhost:8080": true}
	if s := os.Getenv("RIG_SPRITE_ORIGIN"); s != "" {
		origins[s] = true
	}
	h := &hub{clients: make(map[chan []byte]bool)}
	local := http.NewServeMux()
	local.HandleFunc("GET /gamepad", h.output)
	lan := http.NewServeMux()
	lan.HandleFunc("GET /input", h.input(peer, origins))
	lan.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("Riglab bridge ready")) })
	cert, key := lantls.Certificate(ip)
	srv := http.Server{Addr: ip + ":" + env("RIG_INPUT_PORT", "8444"), Handler: lan, ReadHeaderTimeout: 5 * time.Second}
	loop := http.Server{Addr: "127.0.0.1:" + env("RIG_OUTPUT_PORT", "8787"), Handler: local, ReadHeaderTimeout: 5 * time.Second}
	go func() { log.Fatal(loop.ListenAndServe()) }()
	log.Printf("Quest %s -> wss://%s/input -> ws://%s/gamepad", peer, srv.Addr, loop.Addr)
	log.Fatal(srv.ListenAndServeTLS(cert, key))
}
