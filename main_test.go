package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func testServer(t *testing.T) (*server, *httptest.Server) {
	t.Helper()
	s, err := openServer(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	h := httptest.NewServer(s.routes())
	t.Cleanup(h.Close)
	return s, h
}
func call(t *testing.T, h *httptest.Server, method, path, body, token string, cookie *http.Cookie, status int) (string, *http.Cookie) {
	t.Helper()
	req, err := http.NewRequest(method, h.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	if cookie != nil {
		req.AddCookie(cookie)
	}
	r, err := h.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(r.Body)
	if r.StatusCode != status {
		t.Fatalf("%s %s: %d want %d %s", method, path, r.StatusCode, status, b)
	}
	if len(r.Cookies()) > 0 {
		cookie = r.Cookies()[0]
	}
	return strings.TrimSpace(string(b)), cookie
}

func TestPlacement(t *testing.T) {
	s, h := testServer(t)
	_, a := call(t, h, "GET", "/api/placement", "", "", nil, 200)
	_, b := call(t, h, "GET", "/api/placement", "", "", nil, 200)
	pose := `{"position":[0.02,-0.2,-0.5],"rotation":[0,0,0,1]}`
	if !a.HttpOnly || a.Value == b.Value {
		t.Fatal("device identifiers")
	}
	call(t, h, "PUT", "/api/placement", pose, "", nil, 401)
	call(t, h, "PUT", "/api/placement", "{}", "", a, 400)
	call(t, h, "PUT", "/api/placement", pose, "", a, 204)
	for _, c := range []*http.Cookie{a, b} {
		got, _ := call(t, h, "GET", "/api/placement", "", "", c, 200)
		if c == a && got != pose || c == b && got != "null" {
			t.Fatal(got)
		}
	}
	s2, e := openServer(s.dir, "owner")
	if e != nil {
		t.Fatal(e)
	}
	h2 := httptest.NewServer(s2.routes())
	defer h2.Close()
	if got, _ := call(t, h2, "GET", "/api/placement", "", "", a, 200); got != pose {
		t.Fatal("restart", got)
	}
}

func TestJobs(t *testing.T) {
	for _, fail := range []bool{false, true} {
		t.Run(fmt.Sprint("failure=", fail), func(t *testing.T) {
			s, h := testServer(t)
			s.cli = s.path("mock")
			end := "cp draft.json final.json"
			if fail {
				end = "echo '{}' > final.json"
			}
			script := `#!/bin/sh
set -eu
cat >/dev/null
test -s AGENTS.md
test -s rig.schema.json
echo '{"type":"turn.started"}'
echo '{"type":"item.started","item":{"type":"command_execution","command":"cat current.json # secret"}}'
sleep 0.2
echo '{"type":"item.completed","item":{"type":"file_change","changes":[{"path":"secret"}]}}'
sed 's/Apex GT/Updated/g' current.json > draft.json
sleep 1
` + end + `
echo '{"type":"turn.completed"}'
`
			if err := os.WriteFile(s.cli, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			url := "ws" + strings.TrimPrefix(h.URL, "http") + "/ws"
			connect := func() *websocket.Conn {
				c, _, e := websocket.Dial(ctx, url, nil)
				if e != nil {
					t.Fatal(e)
				}
				t.Cleanup(func() { c.CloseNow() })
				c.SetReadLimit(maxModel * 2)
				return c
			}
			c := connect()
			readState := func() State {
				_, b, e := c.Read(ctx)
				if e != nil {
					t.Fatal(e)
				}
				var v State
				if json.Unmarshal(b, &v) != nil || strings.Contains(string(b), "secret") {
					t.Fatal("invalid state")
				}
				return v
			}
			if readState().Revision != 1 {
				t.Fatal("seed")
			}
			body := `{"prompt":"secret"}`
			call(t, h, "POST", "/api/owner/check", "", "", nil, 401)
			call(t, h, "POST", "/api/owner/check", "", "owner", nil, 204)
			call(t, h, "POST", "/api/tasks", body, "", nil, 401)
			call(t, h, "POST", "/api/tasks", "{}", "owner", nil, 400)
			res, _ := call(t, h, "POST", "/api/tasks", body, "owner", nil, 202)
			var job task
			json.Unmarshal([]byte(res), &job)
			call(t, h, "POST", "/api/tasks", body, "owner", nil, 409)
			call(t, h, "GET", "/api/tasks/"+job.ID, "", "", nil, 401)
			seenReading := false
			for {
				v := readState()
				if v.Activity == "reading" && v.StartedAt > 0 {
					seenReading = true
				}
				if v.Draft > 0 {
					if !seenReading {
						t.Fatal("missing activity")
					}
					break
				}
				if v.Status == "failed" || v.Status == "completed" {
					t.Fatal("no preview")
				}
			}
			if b, _ := call(t, h, "GET", "/api/rig", "", "", nil, 200); strings.Contains(b, "Updated") {
				t.Fatal("draft published")
			}
			c.CloseNow()
			c = connect()
			if readState().Draft != 1 {
				t.Fatal("missing reconnect draft")
			}
			for {
				v := readState()
				if v.Status != "failed" && v.Status != "completed" {
					continue
				}
				if fail != (v.Status == "failed") || fail != (v.Revision == 1) || fail == strings.Contains(string(v.Model), "Updated") {
					t.Fatal("unexpected final", v.Status)
				}
				s2, err := openServer(s.dir, "owner")
				if err != nil || s2.published.Revision != v.Revision {
					t.Fatal("restart", err)
				}
				b, _ := call(t, h, "GET", "/api/tasks/"+job.ID, "", "owner", nil, 200)
				if !strings.Contains(b, v.Status) {
					t.Fatal(b)
				}
				break
			}
		})
	}
}
func TestInvalidModels(t *testing.T) {
	seed := string(bundled("models/default.json"))
	for _, change := range [][2]string{{"wheel", "arbitraryCode"}, {"\"moving\":true", "\"moving\":false"}, {"\"mat\":\"case\"", "\"mat\":\"missing\""}, {"\"version\":1", "\"version\":1,\"script\":1"}} {
		if validate([]byte(strings.Replace(seed, change[0], change[1], 1))) == nil {
			t.Fatal(change)
		}
	}
	dir := t.TempDir()
	path, _ := filepath.Abs("models/default.json")
	if err := os.Symlink(path, filepath.Join(dir, "model")); err != nil {
		t.Fatal(err)
	}
	if _, err := resultFile(dir, "model"); err == nil {
		t.Fatal("followed symlink")
	}
}

func TestInterruptedJob(t *testing.T) {
	s, _ := testServer(t)
	ongoing := task{id(), "queued", 2, ""}
	if e := store(s.path("active.json"), ongoing); e != nil {
		t.Fatal(e)
	}
	s2, e := openServer(s.dir, "owner")
	if e != nil {
		t.Fatal(e)
	}
	b, e := os.ReadFile(s2.path("tasks", ongoing.ID+".json"))
	if e != nil || !strings.Contains(string(b), "interrupted") || s2.active || s2.state.Revision != 1 {
		t.Fatal(string(b), e)
	}
}

func TestRigBindings(t *testing.T) {
	seed := string(bundled("models/default.json"))
	for _, change := range [][2]string{{`"id":"A"`, `"id":"B"`}, {`"button":0`, `"button":17`}, {`"kind":"button"`, `"kind":"pedal"`}, {`"id":"A"`, `"id":"A","grip":true`}} {
		if validate([]byte(strings.Replace(seed, change[0], change[1], 1))) == nil {
			t.Error(change)
		}
	}
}

func TestStartupInApplicationSupport(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Application Support", "Riglab")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// Re-run package initialization in the same directory layout as the Mac app.
	cmd := exec.Command(exe, "-test.run=^$")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("startup: %v: %s", err, out)
	}
}

func TestWorkerDiagnostics(t *testing.T) {
	t.Setenv("RIG_SPRITE", "0")
	for _, tc := range []struct{ name, script, want string }{
		{"option", `echo "error: unexpected argument '--ephemeral' found" >&2
cat >&2
exit 2`, `exit status 2 (last_event=none hint="unsupported CLI option --ephemeral`},
		{"turn", `echo '{"type":"turn.failed","error":{"message":"rate limit private-data"}}'
exit 1`, `last_event=turn.failed hint="rate limit"`},
		{"unknown", `echo 'private-data' >&2
head -c 100000 /dev/zero >&2
exit 1`, `hint="unclassified" stderr_bytes_captured=16384`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _ := testServer(t)
			s.cli = s.path("mock")
			script := `#!/bin/sh
case "$*" in
 *'--sandbox workspace-write --ignore-user-config --disable memories -c web_search="disabled" -') ;;
 *) exit 99 ;;
esac
` + tc.script
			if err := os.WriteFile(s.cli, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			var logs bytes.Buffer
			prev := log.Writer()
			log.SetOutput(&logs)
			defer log.SetOutput(prev)
			job := task{id(), "queued", 2, ""}
			s.run(job, "private-data")
			got := logs.String()
			if !strings.Contains(got, job.ID+": failed elapsed=") || !strings.Contains(got, tc.want) || strings.Contains(got, "private-data") {
				t.Errorf("unexpected diagnostics: %s", got)
			}
			b, err := os.ReadFile(s.path("tasks", job.ID+".json"))
			if err != nil || !bytes.Contains(b, []byte("generation or validation failed")) || bytes.Contains(b, []byte("hint=")) {
				t.Fatal("unexpected task record", err)
			}
		})
	}
}
