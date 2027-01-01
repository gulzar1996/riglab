package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"math"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/coder/websocket"
)

type Rig struct {
	Revision int             `json:"revision"`
	Model    json.RawMessage `json:"model"`
}
type State struct {
	Rig
	TaskID    string       `json:"taskId,omitempty"`
	Status    string       `json:"status"`
	Draft     int          `json:"draft"`
	StartedAt int64        `json:"startedAt,omitempty"`
	Waiting   int          `json:"waiting,omitempty"`
	Activity  string       `json:"activity,omitempty"`
	Reading   string       `json:"reading,omitempty"`
	Change    *modelChange `json:"change,omitempty"`
}
type server struct {
	library         libraryState
	models          map[int]modelInfo
	mu              sync.Mutex
	dir, token, cli string
	timeout         time.Duration
	published       Rig
	state           State
	clients         map[chan []byte]bool
	active          bool
	queue           []queuedJob
	stopping        bool
	jobs            sync.WaitGroup
	shutdown        context.Context
	gateway         func(context.Context) string
}

func id() string {
	var b [24]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func (s *server) path(parts ...string) string { return filepath.Join(s.dir, filepath.Join(parts...)) }
func (s *server) publish(r Rig) error {
	if err := store(s.path("revisions", fmt.Sprintf("%08d.json", r.Revision)), r); err != nil {
		return err
	}
	l := s.library
	l.Latest = r.Revision
	return s.commit(r, l)
}
func openServer(dir, token string) (*server, error) {
	return openSeed(dir, token, bundled("models/default.json"))
}
func openSeed(dir, token string, seed []byte) (*server, error) {
	s := &server{shutdown: context.Background(), dir: dir, token: token, cli: "codex", timeout: 10 * time.Minute, clients: make(map[chan []byte]bool)}
	if os.Getenv("RIG_SPRITE") == "1" {
		s.gateway = deepgramGateway
	}
	for _, sub := range []string{"placements", "tasks", "pending", "revisions", "workspace"} {
		if err := os.MkdirAll(s.path(sub), 0700); err != nil {
			return nil, err
		}
	}
	b, err := os.ReadFile(s.path("current.json"))
	if errors.Is(err, os.ErrNotExist) {
		r := Rig{1, seed}
		if err = validate(r.Model); err == nil {
			err = s.publish(r)
		}
	} else if err == nil {
		var current currentFile
		if err = json.Unmarshal(b, &current); err == nil {
			s.published = current.Rig
			s.library = current.libraryState
			if s.library.Latest < s.published.Revision {
				s.library.Latest = s.published.Revision
			}
			err = checkModel(s.published.Model, false)
		}
	}
	if err != nil {
		return nil, err
	}
	if err = s.loadLibrary(); err != nil {
		return nil, err
	}
	s.state = State{Rig: s.published, Status: "idle"}
	// A single service owns this data directory. Never resume stale drafts.
	// Include the legacy single-worker marker when upgrading.
	markers, err := os.ReadDir(s.path("pending"))
	if err != nil {
		return nil, err
	}
	paths := []string{s.path("active.json")}
	for _, m := range markers {
		if strings.HasSuffix(m.Name(), ".json") {
			paths = append(paths, s.path("pending", m.Name()))
		}
	}
	for _, path := range paths {
		b, e := os.ReadFile(path)
		if errors.Is(e, os.ErrNotExist) {
			continue
		}
		if e != nil {
			return nil, e
		}
		var t task
		if json.Unmarshal(b, &t) != nil || !validID.MatchString(t.ID) {
			return nil, fmt.Errorf("invalid task marker: %s", path)
		}
		t.Status = "failed"
		t.Error = "service interrupted"
		if t.Revision > 0 && t.Revision <= s.library.Latest {
			t.Status = "completed"
			t.Error = ""
		}
		if err := store(s.path("tasks", t.ID+".json"), t); err != nil {
			return nil, err
		}
		if err := os.Remove(path); err != nil {
			return nil, err
		}
	}
	return s, nil
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}
func read(w http.ResponseWriter, r *http.Request, target any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	d.DisallowUnknownFields()
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") || d.Decode(target) != nil || d.Decode(new(any)) != io.EOF {
		http.Error(w, "invalid JSON", 400)
		return false
	}
	return true
}
func (s *server) owner(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.token == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+s.token)) != 1 {
			http.Error(w, "owner token required", 401)
			return
		}
		h(w, r)
	}
}
func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	dir, _ := fs.Sub(assets, "web/dist")
	mux.Handle("GET /", http.FileServer(http.FS(dir)))
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { reply(w, 200, map[string]bool{"ok": true}) })
	mux.HandleFunc("GET /api/rig", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		v := s.published
		s.mu.Unlock()
		reply(w, 200, v)
	})
	mux.HandleFunc("GET /api/controllers", s.controllers)
	mux.HandleFunc("GET /api/controllers/{revision}", s.getRevision)
	mux.HandleFunc("POST /api/controllers", s.owner(s.changeController))
	mux.HandleFunc("DELETE /api/controllers", s.owner(s.changeController))
	mux.HandleFunc("GET /api/placement", s.placement)
	mux.HandleFunc("PUT /api/placement", s.placement)
	mux.HandleFunc("DELETE /api/placement", s.placement)
	mux.HandleFunc("POST /api/transcribe", s.owner(s.transcribe))
	mux.HandleFunc("POST /api/owner/check", s.owner(func(w http.ResponseWriter, r *http.Request) {
		if s.gateway != nil {
			w.Header().Set("X-Rig-Voice", "deepgram")
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	mux.HandleFunc("POST /api/tasks", s.owner(s.start))
	mux.HandleFunc("GET /api/tasks/{id}", s.owner(s.lookup))
	mux.HandleFunc("GET /ws", s.socket)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		mux.ServeHTTP(w, r)
	})
}

var validID = regexp.MustCompile("^[0-9a-f]{48}$")

type placement struct {
	Position []float64 `json:"position"`
	Rotation []float64 `json:"rotation"`
}

func (s *server) placement(w http.ResponseWriter, r *http.Request) {
	c, err := r.Cookie("rig_device")
	if err != nil || !validID.MatchString(c.Value) {
		if r.Method != "GET" {
			http.Error(w, "fetch placement first", 401)
			return
		}
		c = &http.Cookie{Name: "rig_device", Value: id(), Path: "/api/placement", MaxAge: 31536000, HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" || strings.HasSuffix(r.Host, ".sprites.app")}
		http.SetCookie(w, c)
	}
	path := s.path("placements", c.Value+".json")
	if r.Method == "DELETE" {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			http.Error(w, "storage error", 500)
			return
		}
		w.WriteHeader(204)
		return
	}
	if r.Method == "GET" {
		b, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			reply(w, 200, nil)
			return
		}
		if err != nil {
			http.Error(w, "storage error", 500)
			return
		}
		reply(w, 200, json.RawMessage(b))
		return
	}
	var p placement
	if !read(w, r, &p) {
		return
	}
	norm, dist := 0., 0.
	for _, q := range p.Rotation {
		norm += q * q
	}
	for _, x := range p.Position {
		dist += x * x
	}
	if len(p.Position) != 3 || len(p.Rotation) != 4 || math.Abs(norm-1) > .01 || dist > 25 {
		http.Error(w, "invalid pose", 400)
		return
	}
	if store(path, p) != nil {
		http.Error(w, "storage error", 500)
		return
	}
	w.WriteHeader(204)
}

// Subscribers receive complete snapshots. A slow viewer needs only the latest.
func (s *server) sendLocked() {
	b := s.snapshot()
	for c := range s.clients {
		select {
		case <-c:
		default:
		}
		c <- b
	}
}
func (s *server) socket(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	ctx := conn.CloseRead(r.Context())
	ch := make(chan []byte, 1)
	s.mu.Lock()
	s.clients[ch] = true
	b := s.snapshot()
	ch <- b
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.clients, ch); s.mu.Unlock() }()
	tick := time.NewTicker(25 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case b := <-ch:
			cx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = conn.Write(cx, websocket.MessageText, b)
			cancel()
		case <-tick.C:
			cx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err = conn.Ping(cx)
			cancel()
		}
		if err != nil {
			return
		}
	}
}

func main() {
	check := flag.String("validate", "", "check rig JSON and exit")
	seed := flag.String("managed-seed", "", "run under the Mac launcher with this initial model")
	flag.Parse()
	if *check != "" {
		b, e := os.ReadFile(*check)
		if e == nil {
			e = validate(b)
		}
		if e != nil {
			log.Fatal(e)
		}
		return
	}
	dir := os.Getenv("RIG_DATA")
	if dir == "" {
		dir = "data"
	}
	addr := os.Getenv("RIG_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	if *seed != "" {
		if err := managed(dir, addr, *seed); err != nil {
			log.Fatal(err)
		}
		return
	}
	token := os.Getenv("RIG_OWNER_TOKEN")
	os.Unsetenv("RIG_OWNER_TOKEN")
	if token == "" {
		log.Print("Owner API disabled. Set RIG_OWNER_TOKEN to enable prompts.")
	}
	s, err := openServer(dir, token)
	if err != nil {
		log.Fatal(err)
	}
	log.Print("Serving rig on ", addr)
	srv := http.Server{Addr: addr, Handler: s.routes(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second}
	log.Fatal(srv.ListenAndServe())
}

// The launcher owns stdin. Losing it also shuts down any active worker.
func managed(dir, addr, seed string) error {
	l, e := net.Listen("tcp4", addr)
	if e != nil {
		return e
	}
	defer l.Close()
	if e = os.MkdirAll(dir, 0700); e != nil {
		return e
	}
	lock, e := os.OpenFile(filepath.Join(dir, "server.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if e != nil {
		return e
	}
	defer lock.Close()
	if e = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		return e
	}
	path := filepath.Join(dir, "owner-token")
	token, e := os.ReadFile(path)
	if os.IsNotExist(e) {
		token = []byte(id())
		e = os.WriteFile(path, token, 0600)
	}
	if e != nil {
		return e
	}
	initial, e := os.ReadFile(seed)
	if e != nil {
		return e
	}
	s, e := openSeed(dir, strings.TrimSpace(string(token)), initial)
	if e != nil {
		return e
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.shutdown = ctx
	srv := http.Server{Handler: s.routes(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second}
	done := make(chan error, 1)
	go func() { done <- srv.Serve(l) }()
	go func() { io.Copy(io.Discard, os.Stdin); cancel() }()
	fmt.Println("ready")
	select {
	case e := <-done:
		return e
	case <-ctx.Done():
	}
	s.mu.Lock()
	s.stopping = true
	s.mu.Unlock()
	s.jobs.Wait()
	return srv.Close()
}
