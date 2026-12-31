package viewer

import (
	"net/http"
	"net/http/httputil"
	"net/url"
)

func Handler(host string, upstream *url.URL) http.Handler {
	proxy := &httputil.ReverseProxy{Rewrite: func(p *httputil.ProxyRequest) {
		p.SetURL(upstream)
		// Preserve the headset's Host for the WebSocket origin check.
		p.Out.Host = p.In.Host
		p.SetXForwarded()
		if p.In.Method != "POST" && !(p.In.Method == "DELETE" && p.In.URL.Path == "/api/controllers") {
			p.Out.Header.Del("Authorization")
		}
	}}
	mux := http.NewServeMux()
	for _, route := range []string{"GET /{$}", "GET /tester.html", "GET /assets/", "GET /ws", "POST /api/transcribe", "POST /api/tasks", "POST /api/owner/check", "GET /health", "GET /api/rig", "GET /api/controllers", "GET /api/controllers/{revision}", "POST /api/controllers", "DELETE /api/controllers", "GET /api/placement", "PUT /api/placement", "DELETE /api/placement"} {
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
