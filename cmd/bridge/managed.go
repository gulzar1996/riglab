package main

import (
	"bufio"
	"byo-rig/internal/lantls"
	"byo-rig/internal/viewer"
	"crypto/rand"
	"crypto/tls"
	"fmt"
	"github.com/coder/websocket"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"
)

type request struct {
	code    string
	conn    *websocket.Conn
	approve chan struct{}
	allowed bool
}

// Only the owning app can make decisions, via the inherited pipe.
func (h *hub) decide(line string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := h.pair
	if p == nil {
		return
	}
	switch line {
	case "approve " + p.code:
		if !p.allowed {
			p.allowed = true
			close(p.approve)
		}
	case "reject " + p.code, "disconnect":
		go p.conn.Close(websocket.StatusPolicyViolation, "Disconnected")
	}
}

func (h *hub) paired(host string, network *net.IPNet, wait time.Duration) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		peer, _, _ := net.SplitHostPort(r.RemoteAddr)
		if r.Host != host || r.Header.Get("Origin") != "https://"+host || !network.Contains(net.ParseIP(peer)) {
			http.Error(w, "Forbidden", 403)
			return
		}
		c := upgrade(w, r)
		if c == nil {
			return
		}
		defer c.CloseNow()
		n, e := rand.Int(rand.Reader, big.NewInt(1000000))
		if e != nil {
			return
		}
		p := &request{fmt.Sprintf("%06d", n), c, make(chan struct{}), false}
		h.mu.Lock()
		if h.pair != nil {
			h.mu.Unlock()
			c.Close(websocket.StatusPolicyViolation, "Busy")
			return
		}
		h.pair = p
		h.report("pending " + p.code)
		h.mu.Unlock()
		defer func() { h.send([]byte("null")); h.mu.Lock(); h.pair = nil; h.report("waiting"); h.mu.Unlock() }()
		if c.Write(r.Context(), websocket.MessageText, []byte("pending "+p.code)) != nil {
			return
		}
		// Read while waiting so closing the headset immediately clears the prompt.
		first := make(chan []byte, 1)
		c.SetReadLimit(16384)
		go func() { _, data, _ := c.Read(r.Context()); first <- data }()
		select {
		case <-first:
			return
		case <-time.After(wait):
			c.Close(websocket.StatusPolicyViolation, "Expired")
			return
		case <-p.approve:
		}
		if c.Write(r.Context(), websocket.MessageText, []byte("approved")) != nil {
			return
		}
		h.report("connected")
		select {
		case data := <-first:
			if !h.forward(data) {
				return
			}
		case <-time.After(2 * time.Second):
			return
		}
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
	mux.HandleFunc("GET /input", h.paired(host, network, time.Minute))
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
		h.decide(scan.Text())
	}
}
