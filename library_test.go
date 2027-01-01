package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestControllerLibrary(t *testing.T) {
	s, h := testServer(t)
	seed := s.published.Model
	for i, name := range []string{"Maze Arcade", "Maze Arcade", "Arcade Studio", "Apex GT"} {
		if err := s.publish(Rig{i + 2, bytes.Replace(seed, []byte("Apex GT"), []byte(name), 1)}); err != nil {
			t.Fatal(err)
		}
	}
	// Load legacy history without library metadata.
	if err := store(s.path("current.json"), s.published); err != nil {
		t.Fatal(err)
	}
	h.Close()
	s, err := openServer(s.dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	h = httptest.NewServer(s.routes())
	defer h.Close()
	const path = "/api/controllers"
	catalog, _ := call(t, h, "GET", path, "", "", nil, 200)
	if !strings.Contains(catalog, `"type":"wheel"`) || !strings.Contains(catalog, `"versions":[2,3]`) || strings.Count(catalog, "versions") != 3 {
		t.Fatal(catalog)
	}
	change := func(method string, n, g int, name string, status int) {
		t.Helper()
		call(t, h, method, path, fmt.Sprintf(`{"revision":%d,"generation":%d,"confirm":%q}`, n, g, name), "owner", nil, status)
	}
	change("DELETE", 5, 0, "Apex GT", 403)
	for _, token := range []string{"", "wrong"} {
		call(t, h, "POST", path, `{"revision":2,"generation":0}`, token, nil, 401)
	}
	change("POST", 2, 0, "", 204)
	change("POST", 3, 0, "", 409)
	change("DELETE", 2, 1, "", 409)
	change("POST", 3, 1, "", 204)
	change("DELETE", 2, 1, "Maze Arcade", 409)
	for _, token := range []string{"", "wrong"} {
		call(t, h, "DELETE", path, `{"revision":3,"generation":2,"confirm":"Maze Arcade"}`, token, nil, 401)
	}
	change("DELETE", 3, 2, "Maze Arcade", 204)
	if s.published.Revision != 5 {
		t.Fatal("expected newest Apex GT")
	}
	for _, n := range []string{"2", "3"} {
		call(t, h, "GET", path+"/"+n, "", "", nil, 404)
		if _, err := os.Stat(s.path("revisions", "0000000"+n+".json")); err != nil {
			t.Fatal(err)
		}
	}
	change("POST", 2, 3, "", 404)
	change("POST", 1, 3, "", 204)
	change("DELETE", 1, 4, "Apex GT", 403)
	restored, err := openServer(s.dir, "owner")
	if err != nil || restored.published.Revision != 1 || len(restored.models) != 3 || restored.library.Latest != 5 {
		t.Fatal("restart", err)
	}
	s.cli = s.path("mock")
	if err := os.WriteFile(s.cli, []byte("#!/bin/sh\ncat >/dev/null\ncp current.json final.json\necho '{\"type\":\"turn.completed\"}'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	result, _ := call(t, h, "POST", "/api/tasks", `{"prompt":"test"}`, "owner", nil, 202)
	var job task
	if json.Unmarshal([]byte(result), &job) != nil || job.Revision != 6 {
		t.Fatal(result)
	}
	s.jobs.Wait()
	if s.published.Revision != 6 || len(s.models) != 4 {
		t.Fatal("branch lost history")
	}
}

func TestLibraryBusyAndMissingRevision(t *testing.T) {
	s, h := testServer(t)
	s.mu.Lock()
	s.active = true
	s.mu.Unlock()
	const request = `{"revision":1,"generation":1}`
	call(t, h, "POST", "/api/controllers", request, "owner", nil, 409)
	call(t, h, "DELETE", "/api/controllers", request, "owner", nil, 409)
	s.mu.Lock()
	s.active = false
	s.mu.Unlock()
	if err := os.Remove(s.path("revisions", "00000001.json")); err != nil {
		t.Fatal(err)
	}
	call(t, h, "POST", "/api/controllers", request, "owner", nil, 500)
	if s.library.Generation != 1 || s.published.Revision != 1 {
		t.Fatal("failed selection changed state")
	}
}

func TestLibraryCustomSeed(t *testing.T) {
	seed := bytes.Replace(bundled("models/default.json"), []byte("Apex GT"), []byte("Custom"), 1)
	s, err := openSeed(t.TempDir(), "owner", seed)
	if err != nil {
		t.Fatal(err)
	}
	h := httptest.NewServer(s.routes())
	defer h.Close()
	call(t, h, "DELETE", "/api/controllers", `{"revision":1,"generation":1,"confirm":"Custom"}`, "owner", nil, 204)
	if describeModel(s.published).Name != "Apex GT" || s.library.Latest != 2 {
		t.Fatal("missing protected fallback")
	}
}
