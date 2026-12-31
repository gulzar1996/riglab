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

const maxWaiting = 16

// Only task metadata goes to disk. The brief lives until its turn runs.
type queuedJob struct {
	task   task
	prompt string
}

type task struct {
	ID       string `json:"taskId"`
	Status   string `json:"status"`
	Revision int    `json:"targetRevision,omitempty"`
	Error    string `json:"error,omitempty"`
}

func (s *server) lookup(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("id")
	if !validID.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	s.mu.Lock()
	for _, job := range s.queue {
		if job.task.ID == name {
			s.mu.Unlock()
			reply(w, 200, job.task)
			return
		}
	}
	v, active, target := s.state, s.active, s.library.Latest+1
	s.mu.Unlock()
	if active && name == v.TaskID {
		reply(w, 200, task{name, v.Status, target, ""})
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
	if s.stopping || s.shutdown.Err() != nil {
		s.mu.Unlock()
		http.Error(w, "server stopping", 503)
		return
	}
	if len(s.queue) >= maxWaiting {
		s.mu.Unlock()
		http.Error(w, "queue full", 429)
		return
	}
	t := task{ID: id(), Status: "queued"}
	if !s.active {
		t.Revision = s.library.Latest + 1
	}
	if err := store(s.path("pending", t.ID+".json"), t); err != nil {
		s.mu.Unlock()
		http.Error(w, "storage error", 500)
		return
	}
	if s.active {
		s.queue = append(s.queue, queuedJob{t, body.Prompt})
		s.state.Waiting = len(s.queue)
		s.sendLocked()
	} else {
		s.launchLocked(t, body.Prompt)
	}
	s.mu.Unlock()
	reply(w, 202, t)
}

func (s *server) launchLocked(t task, prompt string) {
	s.active = true
	s.state = State{Rig: s.published, TaskID: t.ID, Status: t.Status, StartedAt: time.Now().UnixMilli(), Waiting: len(s.queue)}
	s.sendLocked()
	s.jobs.Add(1)
	go func() { defer s.jobs.Done(); s.run(t, prompt) }()
}

func (s *server) finishLocked(t task) {
	if err := store(s.path("tasks", t.ID+".json"), t); err != nil {
		log.Print(err)
		return
	}
	if err := os.Remove(s.path("pending", t.ID+".json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Print(err)
	}
}

// Keep the lock across handoff so no library change or new request can jump the queue.
func (s *server) nextLocked() {
	for len(s.queue) > 0 {
		job := s.queue[0]
		s.queue[0] = queuedJob{}
		s.queue = s.queue[1:]
		t := job.task
		if s.stopping || s.shutdown.Err() != nil {
			t.Error = "service interrupted"
		} else {
			// A failed predecessor doesn't consume a revision.
			t.Revision = s.library.Latest + 1
			if err := store(s.path("pending", t.ID+".json"), t); err == nil {
				s.launchLocked(t, job.prompt)
				return
			}
			t.Error = "storage error"
		}
		t.Status = "failed"
		s.finishLocked(t)
	}
	s.active = false
}

func (s *server) stage(status string, draft []byte, change *modelChange) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Status = status
	s.state.Activity = ""
	s.state.Reading = ""
	s.state.Change = change
	if draft != nil {
		s.state.Model = draft
		s.state.Draft++
	}
	s.sendLocked()
}
func (s *server) run(t task, prompt string) {
	started := time.Now()
	log.Printf("task %s: started target_revision=%d timeout=%s", t.ID, t.Revision, s.timeout)
	ctx, cancel := context.WithTimeout(s.shutdown, s.timeout)
	defer cancel()
	if os.Getenv("RIG_SPRITE") == "1" {
		// The browser may disconnect before the job completes.
		if err := exec.CommandContext(ctx, "sprite-env", "keep-awake", "--for", "12m").Run(); err != nil {
			log.Printf("task %s: keep-awake failed: %v", t.ID, err)
		}
	}
	reporter := terminalReporter(s.published.Model)
	b, err := s.generate(ctx, t.ID, prompt, reporter)
	var finalChange *modelChange
	if err == nil {
		finalChange = reporter.report("final.json", b)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		if err = s.publish(Rig{t.Revision, b}); err != nil {
			err = fmt.Errorf("publish: %w", err)
		}
	}
	if err != nil {
		if ctx.Err() != nil {
			err = fmt.Errorf("%v: %w", ctx.Err(), err)
		}
		log.Printf("task %s: failed elapsed=%s: %v", t.ID, time.Since(started).Round(time.Millisecond), err)
		finalChange = nil
		t.Status = "failed"
		t.Error = "generation or validation failed"
		if ctx.Err() != nil {
			t.Error = "generation timed out"
		}
		if errors.Is(err, exec.ErrNotFound) {
			t.Error = "Agent CLI unavailable"
		}
	} else {
		t.Status = "completed"
		log.Printf("task %s: [Agent] Published revision=%d elapsed=%s", t.ID, t.Revision, time.Since(started).Round(time.Millisecond))
	}
	s.finishLocked(t)
	s.state = State{Rig: s.published, TaskID: t.ID, Status: t.Status, Change: finalChange, Waiting: len(s.queue)}
	s.sendLocked()
	s.nextLocked()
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

// Drain stderr even after the diagnostic limit. Neither stderr nor event
// messages are safe to print verbatim: both can contain the design brief.
type diagnosticBuffer struct{ data []byte }

func (b *diagnosticBuffer) Write(p []byte) (int, error) {
	b.data = append(b.data, p[:min(len(p), 16384-len(b.data))]...)
	return len(p), nil
}

func codexDiagnostic(message string, args []string) string {
	msg := strings.ToLower(message)
	if strings.Contains(msg, "unexpected argument") {
		for _, arg := range args {
			if strings.HasPrefix(arg, "--") && strings.Contains(msg, "unexpected argument '"+arg+"'") {
				return "unsupported CLI option " + arg + " (check the Agent CLI version)"
			}
		}
		return "unexpected CLI argument"
	}
	for _, hint := range []string{"rate limit", "usage limit", "quota", "unauthorized", "401", "403", "429", "login", "authentication", "permission denied", "sandbox", "invalid configuration", "error loading config", "model not found", "connection refused", "timed out", "stream disconnected"} {
		if strings.Contains(msg, hint) {
			return hint
		}
	}
	return ""
}

// Only fixed activity codes and allowlisted filenames may leave the worker. Commands can contain the brief.
func (s *server) activity(taskID, kind, command string, reporter *changeReporter) {
	code, reading := "", ""
	switch kind {
	case "file_change":
		code = "editing"
	case "command_execution":
		code = "working"
		for _, op := range []string{"cat current.json", "cat AGENTS.md", "cat rig.schema.json", "head current.json"} {
			if strings.Contains(command, op) {
				code = "reading"
				_, reading, _ = strings.Cut(op, " ")
				if reporter.out != nil {
					fmt.Fprintln(reporter.out, "[Agent] Reading", reading)
				}
				break
			}
		}
	default:
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.TaskID == taskID && s.state.Status == "running" && (s.state.Activity != code || s.state.Reading != reading) {
		s.state.Reading = reading
		s.state.Activity = code
		s.sendLocked()
	}
}

func (s *server) generate(ctx context.Context, taskID, prompt string, reporter *changeReporter) ([]byte, error) {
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
	cmd := exec.CommandContext(ctx, s.cli, "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "workspace-write", "--ignore-user-config", "--disable", "memories", "-c", `web_search="disabled"`, "-")
	var stderr diagnosticBuffer
	cmd.Stderr = &stderr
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
		if errors.Is(err, exec.ErrNotFound) {
			return nil, fmt.Errorf("start Agent: %w", exec.ErrNotFound)
		}
		return nil, fmt.Errorf("start Agent: %w", err)
	}
	log.Printf("task %s: [Agent] Started pid=%d", taskID, cmd.Process.Pid)
	s.stage("running", nil, nil)
	done := make(chan error, 1)
	go func() {
		scan := bufio.NewScanner(out)
		scan.Buffer(nil, 4<<20)
		success, failed := false, false
		lastEvent, hint := "none", ""
		for scan.Scan() {
			var evt struct {
				Type string `json:"type"`
				Item struct {
					Type    string `json:"type"`
					Command string `json:"command"`
				} `json:"item"`
				Message string `json:"message"`
				Error   struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(scan.Bytes(), &evt) != nil {
				continue
			}
			switch evt.Type {
			case "thread.started", "turn.started":
			case "item.started", "item.completed":
				if evt.Type == "item.started" || evt.Item.Type == "file_change" {
					s.activity(taskID, evt.Item.Type, evt.Item.Command, reporter)
				}
			case "error", "turn.failed":
				failed = failed || evt.Type == "turn.failed"
				if reason := codexDiagnostic(evt.Message+" "+evt.Error.Message, cmd.Args); reason != "" {
					hint = reason
				}
			case "turn.completed":
				success = true
			default:
				continue
			}
			lastEvent = evt.Type
		}
		if scan.Err() != nil {
			cmd.Cancel()
		}
		err := cmd.Wait()
		if scan.Err() != nil {
			err = fmt.Errorf("reading Agent events: %w", scan.Err())
		} else if err == nil && (!success || failed) {
			err = errors.New("incomplete turn")
		}
		if err != nil {
			if hint == "" {
				hint = codexDiagnostic(string(stderr.data), cmd.Args)
			}
			if hint == "" {
				hint = "unclassified"
			}
			done <- fmt.Errorf("Agent: %w (last_event=%s hint=%q stderr_bytes_captured=%d)", err, lastEvent, hint, len(stderr.data))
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
				s.stage("running", b, reporter.report("draft.json", b))
				log.Printf("task %s: preview bytes=%d", taskID, len(b))
			}
		case err := <-done:
			if err != nil {
				return nil, err
			}
			s.stage("validating", nil, nil)
			log.Printf("task %s: [Agent] Validating final.json", taskID)
			b, err := resultFile(dir, "final.json")
			if err != nil {
				if len(b) == 0 {
					return nil, fmt.Errorf("final.json missing, empty or unreadable: %w", err)
				}
				return nil, fmt.Errorf("final.json validation failed (%d bytes, %T)", len(b), err)
			}
			return b, nil
		}
	}
}
