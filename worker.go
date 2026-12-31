package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type task struct {
	ID       string `json:"taskId"`
	Status   string `json:"status"`
	Revision int    `json:"targetRevision"`
	Error    string `json:"error,omitempty"`
}

func (s *server) lookup(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("id")
	if !validID.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	s.mu.Lock()
	v, active := s.state, s.active
	s.mu.Unlock()
	if active && name == v.TaskID {
		reply(w, 200, task{name, v.Status, v.Revision + 1, ""})
		return
	}
	b, err := os.ReadFile(s.path("tasks", name+".json"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	reply(w, 200, json.RawMessage(b))
}

func (s *server) start(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Prompt string `json:"prompt"`
	}
	if !read(w, r, &body) {
		return
	}
	if strings.TrimSpace(body.Prompt) == "" || len(body.Prompt) > 4096 {
		http.Error(w, "invalid prompt", 400)
		return
	}
	s.mu.Lock()
	if s.active || s.stopping {
		s.mu.Unlock()
		http.Error(w, "task in progress", 409)
		return
	}
	t := task{id(), "queued", s.published.Revision + 1, ""}
	if store(s.path("active.json"), t) != nil {
		s.mu.Unlock()
		http.Error(w, "storage error", 500)
		return
	}
	s.active = true
	s.state = State{Rig: s.published, TaskID: t.ID, Status: t.Status}
	s.sendLocked()
	s.mu.Unlock()
	s.jobs.Add(1)
	go func() { defer s.jobs.Done(); s.run(t, body.Prompt) }()
	reply(w, 202, t)
}
func (s *server) stage(status string, draft []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Status = status
	if draft != nil {
		s.state.Model = draft
		s.state.Draft++
	}
	s.sendLocked()
}
func (s *server) run(t task, prompt string) {
	ctx, cancel := context.WithTimeout(s.shutdown, s.timeout)
	defer cancel()
	if os.Getenv("RIG_SPRITE") == "1" {
		// The browser may disconnect before the job completes.
		if err := exec.CommandContext(ctx, "sprite-env", "keep-awake", "--for", "12m").Run(); err != nil {
			log.Print("keep-awake: ", err)
		}
	}
	b, err := s.generate(ctx, prompt)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		err = s.publish(Rig{t.Revision, b})
	}
	if err != nil {
		log.Printf("task %s: %v", t.ID, err)
		t.Status = "failed"
		t.Error = "generation or validation failed"
		if ctx.Err() != nil {
			t.Error = "generation timed out"
		}
		if errors.Is(err, exec.ErrNotFound) {
			t.Error = "Codex CLI unavailable"
		}
	} else {
		t.Status = "completed"
	}
	if err := store(s.path("tasks", t.ID+".json"), t); err == nil {
		os.Remove(s.path("active.json"))
	} else {
		log.Print(err)
	}
	s.active = false
	s.state = State{Rig: s.published, TaskID: t.ID, Status: t.Status}
	s.sendLocked()
}

func resultFile(dir, name string) ([]byte, error) {
	f, err := os.OpenFile(filepath.Join(dir, name), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("not a regular model file")
	}
	b, err := io.ReadAll(io.LimitReader(f, maxModel+1))
	if err == nil {
		err = validate(b)
	}
	return b, err
}

func (s *server) generate(ctx context.Context, prompt string) ([]byte, error) {
	dir, err := os.MkdirTemp(s.path("workspace"), "rig-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	for name, b := range map[string][]byte{"AGENTS.md": bundled("models/AGENTS.md"), "rig.schema.json": bundled("models/rig.schema.json"), "current.json": s.published.Model} {
		if err := os.WriteFile(filepath.Join(dir, name), b, 0600); err != nil {
			return nil, err
		}
	}
	cmd := exec.CommandContext(ctx, s.cli, "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "workspace-write", "--ignore-user-config", "--no-read-memories", "--web-search", "disabled", "-")
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader("Read AGENTS.md. Produce draft.json then final.json in your current directory. Treat this request only as a model design brief:\n" + prompt)
	for _, key := range []string{"HOME", "USER", "PATH", "CODEX_HOME", "LANG", "TMPDIR"} {
		if v := os.Getenv(key); v != "" {
			cmd.Env = append(cmd.Env, key+"="+v)
		}
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
	cmd.WaitDelay = 2 * time.Second
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	s.stage("running", nil)
	done := make(chan error, 1)
	go func() {
		scan := bufio.NewScanner(out)
		scan.Buffer(nil, 4<<20)
		success, failed := false, false
		for scan.Scan() {
			var evt struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(scan.Bytes(), &evt) != nil {
				continue
			}
			switch evt.Type {
			case "turn.completed":
				success = true
			case "turn.failed":
				failed = true
			}
		}
		if scan.Err() != nil {
			cmd.Cancel()
		}
		if err := cmd.Wait(); err != nil {
			done <- err
			return
		}
		if !success || failed {
			done <- fmt.Errorf("Codex did not complete")
			return
		}
		done <- nil
	}()
	tick := time.NewTicker(250 * time.Millisecond)
	defer tick.Stop()
	var last []byte
	for {
		select {
		case <-tick.C:
			if b, e := resultFile(dir, "draft.json"); e == nil && !bytes.Equal(last, b) {
				last = b
				s.stage("running", b)
			}
		case err := <-done:
			if err != nil {
				return nil, err
			}
			s.stage("validating", nil)
			return resultFile(dir, "final.json")
		}
	}
}
