package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTranscribe(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/connector/v1/listen" || r.URL.Query().Get("model") != "nova-3" || r.URL.Query().Get("language") != "en" || r.URL.Query().Get("smart_format") != "true" || r.Header.Get("Authorization") != "" || r.Header.Get("Content-Type") != "audio/webm" {
			t.Error("wrong connector request")
		}
		b, _ := io.ReadAll(r.Body)
		switch string(b) {
		case "clip":
			io.WriteString(w, `{"results":{"channels":[{"alternatives":[{"transcript":" Red wheel "},{"transcript":"other"}]}]},"metadata":"secret"}`)
		case "silence":
			io.WriteString(w, `{"results":{"channels":[{"alternatives":[{"transcript":""}]}]}}`)
		case "error":
			http.Error(w, "secret", 403)
		case "broken":
			io.WriteString(w, `{"results":{"channels":[]}}`)
		default:
			t.Error("unexpected audio")
		}
	}))
	defer upstream.Close()
	s := &server{token: "owner"}
	handler := s.routes()
	request := func(body, kind, key string, want int) string {
		r := httptest.NewRequest("POST", "/api/transcribe", strings.NewReader(body))
		if body == "huge" {
			r.ContentLength = maxRecording + 1
		}
		r.Header.Set("Content-Type", kind)
		r.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want || strings.Contains(w.Body.String(), "secret") {
			t.Fatalf("%s: status %d, want %d or private content exposed", body, w.Code, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	const kind = "audio/webm;codecs=opus"
	request("clip", kind, "owner", 503)
	s.gateway = func(context.Context) string { return upstream.URL + "/connector" }
	request("clip", kind, "bad", 401)
	request("clip", "application/json", "owner", 415)
	request("", kind, "owner", 400)
	request("huge", kind, "owner", 413)
	request("broken", kind, "owner", 502)
	request("error", kind, "owner", 502)
	if request("clip", kind, "owner", 200) != `{"transcript":"Red wheel"}` || request("silence", kind, "owner", 200) != `{"transcript":""}` || s.active {
		t.Error("unexpected transcription result or task")
	}
}
