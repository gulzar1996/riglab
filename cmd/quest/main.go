// Command quest adds a development-only HTTPS viewer to a running loopback server.
package main

import (
	"byo-rig/internal/lantls"
	"byo-rig/internal/viewer"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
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

func main() {
	ip := lanIP()
	host := net.JoinHostPort(ip, "8443")
	port := os.Getenv("RIG_LOCAL_PORT")
	if port == "" {
		port = "8080"
	}
	upstream := &url.URL{Scheme: "http", Host: net.JoinHostPort("127.0.0.1", port)}
	client := http.Client{Timeout: 3 * time.Second}
	res, err := client.Get(upstream.String() + "/health")
	if err != nil || res.StatusCode != 200 {
		log.Fatal("Start Riglab on ", upstream.Host, " first")
	}
	res.Body.Close()
	cert, key := lantls.Certificate(ip)
	redirect := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://"+host+r.URL.RequestURI(), http.StatusTemporaryRedirect)
	})
	plain := http.Server{Addr: net.JoinHostPort(ip, "8080"), Handler: redirect, ReadHeaderTimeout: 5 * time.Second}
	secure := http.Server{Addr: host, Handler: viewer.Handler(host, upstream), ReadHeaderTimeout: 5 * time.Second}
	go func() { log.Fatal(plain.ListenAndServe()) }()
	fmt.Printf("Open https://%s/ on Quest. Local development certificate: %s\n", host, cert)
	log.Fatal(secure.ListenAndServeTLS(cert, key))
}
