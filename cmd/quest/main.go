// Command quest adds a development-only HTTPS viewer to a running loopback server.
package main

import (
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

func lanIP() string {
	if ip := os.Getenv("QUEST_IP"); ip != "" {
		if addr := net.ParseIP(ip); addr != nil && addr.To4() != nil && addr.IsPrivate() {
			return ip
		}
		log.Fatal("QUEST_IP must be a private IPv4 address")
	}
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		log.Fatal(err)
	}
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && n.IP.IsPrivate() {
			return n.IP.String()
		}
	}
	log.Fatal("No LAN address found. Connect to Wi-Fi or Ethernet.")
	return ""
}

func certificate(ip string) (string, string) {
	dir := filepath.Join("data", "tls", ip)
	if err := os.MkdirAll(dir, 0700); err != nil {
		log.Fatal(err)
	}
	cert, key := filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	if _, err := os.Stat(key); err != nil || exec.Command("openssl", "x509", "-in", cert, "-checkend", "86400", "-noout").Run() != nil {
		cmd := exec.Command("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "90", "-keyout", key, "-out", cert, "-subj", "/CN="+ip, "-addext", "subjectAltName=IP:"+ip, "-addext", "extendedKeyUsage=serverAuth")
		if out, err := cmd.CombinedOutput(); err != nil {
			log.Fatalf("generating local certificate: %v %s", err, out)
		}
	}
	return cert, key
}

func viewer(host string, upstream *url.URL) http.Handler {
	proxy := &httputil.ReverseProxy{Rewrite: func(p *httputil.ProxyRequest) {
		p.SetURL(upstream)
		// Preserve the headset's Host for the WebSocket origin check.
		p.Out.Host = p.In.Host
		p.SetXForwarded()
		if p.In.Method != "POST" {
			p.Out.Header.Del("Authorization")
		}
	}}
	mux := http.NewServeMux()
	for _, route := range []string{"GET /{$}", "GET /assets/", "GET /ws", "POST /api/tasks", "POST /api/owner/check", "GET /health", "GET /api/rig", "GET /api/placement", "PUT /api/placement", "DELETE /api/placement"} {
		mux.Handle(route, proxy)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host {
			http.Error(w, "Unexpected host", http.StatusMisdirectedRequest)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func main() {
	ip := lanIP()
	host := net.JoinHostPort(ip, "8443")
	upstream, _ := url.Parse("http://127.0.0.1:8080")
	client := http.Client{Timeout: 3 * time.Second}
	res, err := client.Get(upstream.String() + "/health")
	if err != nil || res.StatusCode != 200 {
		log.Fatal("Start make dev on localhost:8080 first")
	}
	res.Body.Close()
	cert, key := certificate(ip)
	redirect := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://"+host+r.URL.RequestURI(), http.StatusTemporaryRedirect)
	})
	plain := http.Server{Addr: net.JoinHostPort(ip, "8080"), Handler: redirect, ReadHeaderTimeout: 5 * time.Second}
	secure := http.Server{Addr: host, Handler: viewer(host, upstream), ReadHeaderTimeout: 5 * time.Second}
	go func() { log.Fatal(plain.ListenAndServe()) }()
	fmt.Printf("Open https://%s/ on Quest. Local development certificate: %s\n", host, cert)
	log.Fatal(secure.ListenAndServeTLS(cert, key))
}
