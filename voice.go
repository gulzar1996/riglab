package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os/exec"
	"strings"
	"time"
)

const maxRecording = 32_000_000

func deepgramGateway(ctx context.Context) string {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	raw, err := exec.CommandContext(ctx, "sprite-env", "connectors", "find", "deepgram").Output()
	var result struct {
		Match     string
		Connector struct {
			Provider string
			URL      string `json:"gateway_base_url"`
		}
	}
	if err != nil || json.Unmarshal(raw, &result) != nil || result.Match != "connected" || result.Connector.Provider != "deepgram" {
		return ""
	}
	return strings.TrimRight(result.Connector.URL, "/")
}

func (s *server) transcribe(w http.ResponseWriter, r *http.Request) {
	if s.gateway == nil {
		http.Error(w, "voice unavailable", 503)
		return
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || (kind != "audio/webm" && kind != "audio/ogg" && kind != "audio/mp4") {
		http.Error(w, "unsupported recording", 415)
		return
	}
	if r.ContentLength > maxRecording {
		http.Error(w, "recording too large", 413)
		return
	}
	audio, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRecording))
	var limit *http.MaxBytesError
	if errors.As(err, &limit) {
		http.Error(w, "recording too large", 413)
		return
	}
	if err != nil || len(audio) == 0 {
		http.Error(w, "invalid recording", 400)
		return
	}
	base := s.gateway(r.Context())
	if base == "" {
		http.Error(w, "voice unavailable", 503)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), "POST", base+"/v1/listen?model=nova-3&language=en&smart_format=true", bytes.NewReader(audio))
	if err != nil {
		http.Error(w, "voice unavailable", 503)
		return
	}
	req.Header.Set("Content-Type", kind)
	client := http.Client{Timeout: 120 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		http.Error(w, "transcription failed", 502)
		return
	}
	defer res.Body.Close()
	var data struct {
		Results struct {
			Channels []struct {
				Alternatives []struct{ Transcript *string }
			}
		}
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&data) != nil || len(data.Results.Channels) == 0 || len(data.Results.Channels[0].Alternatives) == 0 || data.Results.Channels[0].Alternatives[0].Transcript == nil {
		http.Error(w, "transcription failed", 502)
		return
	}
	reply(w, 200, map[string]string{"transcript": strings.TrimSpace(*data.Results.Channels[0].Alternatives[0].Transcript)})
}
