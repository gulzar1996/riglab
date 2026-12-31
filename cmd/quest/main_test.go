package main

import (
	"byo-rig/internal/viewer"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestViewer(t *testing.T) {
	const host = "192.168.1.1:8443"
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		want := ""
		if r.Method == "POST" || (r.Method == "DELETE" && r.URL.Path == "/api/controllers") {
			want = "Bearer test"
		}
		if r.Host != host || r.Header.Get("Authorization") != want || r.Header.Get("X-Forwarded-Proto") != "https" {
			t.Errorf("wrong proxy headers for %s", r.URL.Path)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer backend.Close()
	u, _ := url.Parse(backend.URL)
	proxy := viewer.Handler(host, u)
	for _, tc := range []struct {
		host, method, path string
		status             int
	}{
		{host, "GET", "/", 204}, {host, "GET", "/assets/app.js", 204}, {host, "GET", "/ws", 204},
		{host, "DELETE", "/api/controllers", 204}, {host, "DELETE", "/api/placement", 204},
		{host, "GET", "/api/rig", 204}, {host, "PUT", "/api/placement", 204},
		{host, "POST", "/api/transcribe", 204}, {host, "POST", "/api/tasks", 204}, {host, "POST", "/api/owner/check", 204}, {host, "GET", "/api/tasks/example", 404},
		{"example.org", "GET", "/", 421},
	} {
		req := httptest.NewRequest(tc.method, "https://"+tc.host+tc.path, nil)
		req.Header.Set("Authorization", "Bearer test")
		w := httptest.NewRecorder()
		proxy.ServeHTTP(w, req)
		if w.Code != tc.status {
			t.Errorf("%s %s: got %d, want %d", tc.method, tc.path, w.Code, tc.status)
		}
	}
}
