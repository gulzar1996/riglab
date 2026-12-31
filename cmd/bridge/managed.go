package main

import (
	"bufio"
	"byo-rig/internal/lantls"
	"byo-rig/internal/viewer"
	"crypto/tls"
	"fmt"
	"github.com/coder/websocket"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"
)

func (h *hub) disconnect() {
	h.mu.Lock()
	c := h.quest
	h.mu.Unlock()
	if c != nil {
		go c.Close(websocket.StatusPolicyViolation, "Disconnected")
	}
}

const riglabSprite = "https://byo-gaming-rig-carkv.sprites.app"

func (h *hub) managedInput(host, headset string, network *net.IPNet) http.HandlerFunc {
	sprite := env("RIG_SPRITE_ORIGIN", riglabSprite)
	return func(w http.ResponseWriter, r *http.Request) {
		peer, _, _ := net.SplitHostPort(r.RemoteAddr)
		origin := r.Header.Get("Origin")
		if peer != headset || !network.Contains(net.ParseIP(peer)) || r.Host != host ||
			(origin != "https://"+host && origin != sprite) {
			http.Error(w, "Forbidden", 403)
			return
		}
		c := upgrade(w, r)
		if c == nil {
			return
		}
		defer c.CloseNow()
		h.mu.Lock()
		if h.quest != nil {
			h.mu.Unlock()
			c.Close(websocket.StatusPolicyViolation, "Busy")
			return
		}
		h.quest = c
		h.mu.Unlock()
		defer func() {
			h.send([]byte("null"))
			h.mu.Lock()
			h.quest = nil
			h.report("waiting")
			h.mu.Unlock()
		}()
		// Already-open Quest tabs wait for this legacy ready signal before sending.
		if c.Write(r.Context(), websocket.MessageText, []byte("approved")) != nil {
			return
		}
		h.report("connected")
		h.relay(r, c)
	}
}

func managed(cidr string) {
	ip, network, e := net.ParseCIDR(cidr)
	if e != nil || ip.To4() == nil || !(ip.IsPrivate() || ip.IsLoopback()) {
		log.Fatal("invalid Wi-Fi address")
	}
	host := net.JoinHostPort(ip.String(), env("RIG_INPUT_PORT", "8443"))
	cert, e := lantls.LocalPair("tls", ip)
	if e != nil {
		log.Fatal("certificate: ", e)
	}
	h := &hub{clients: make(map[chan []byte]bool), report: func(s string) { fmt.Println(s) }}
	local := http.NewServeMux()
	local.HandleFunc("GET /gamepad", h.output)
	out, e := net.Listen("tcp4", "127.0.0.1:"+env("RIG_OUTPUT_PORT", "8787"))
	if e != nil {
		log.Fatal(e)
	}
	lan, e := net.Listen("tcp4", host)
	if e != nil {
		log.Fatal(e)
	}
	proxy := viewer.Handler(host, &url.URL{Scheme: "http", Host: "127.0.0.1:" + env("RIG_LOCAL_PORT", "8080")})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /input", h.managedInput(host, env("RIG_HEADSET_IP", "192.168.178.252"), network))
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/mac/", http.StatusTemporaryRedirect)
	})
	mux.HandleFunc("GET /mac/{$}", func(w http.ResponseWriter, r *http.Request) { r.URL.Path = "/"; proxy.ServeHTTP(w, r) })
	mux.Handle("/", proxy)
	serve := func(l net.Listener, handler http.Handler) {
		srv := http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second}
		log.Fatal(srv.Serve(l))
	}
	go serve(out, local)
	go serve(tls.NewListener(lan, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}), mux)
	fmt.Println("ready")
	scan := bufio.NewScanner(os.Stdin)
	for scan.Scan() {
		if scan.Text() == "disconnect" {
			h.disconnect()
		}
	}
}
