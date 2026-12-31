package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
)

// Only current.json carries the archive and allocation state. Old envelopes
// implicitly select the last committed revision with no archived entries.
type libraryState struct {
	Latest     int          `json:"latest"`
	Generation int          `json:"generation"`
	Archived   map[int]bool `json:"archived,omitempty"`
}
type currentFile struct {
	Rig
	libraryState
}
type controller struct {
	Name      string `json:"name"`
	Versions  []int  `json:"versions"`
	Protected bool   `json:"protected"`
}

func modelName(r Rig) string {
	var m struct{ Name string }
	json.Unmarshal(r.Model, &m)
	return strings.TrimSpace(m.Name)
}
func (s *server) revision(n int) (Rig, error) {
	var r Rig
	b, err := os.ReadFile(s.path("revisions", fmt.Sprintf("%08d.json", n)))
	if err != nil {
		return r, err
	}
	if json.Unmarshal(b, &r) != nil || r.Revision != n || checkModel(r.Model, false) != nil {
		return Rig{}, fmt.Errorf("invalid revision %d", n)
	}
	return r, nil
}
func (s *server) loadLibrary() error {
	s.names = map[int]string{}
	files, err := os.ReadDir(s.path("revisions"))
	if err != nil {
		return err
	}
	for _, f := range files {
		n, e := strconv.Atoi(strings.TrimSuffix(f.Name(), ".json"))
		if e != nil || n < 1 || n > s.library.Latest || s.library.Archived[n] || f.Name() != fmt.Sprintf("%08d.json", n) {
			continue
		}
		if r, e := s.revision(n); e == nil {
			s.names[n] = modelName(r)
		}
	}
	s.names[s.published.Revision] = modelName(s.published)
	return nil
}
func (s *server) catalog() []controller {
	groups := map[string]*controller{}
	var ids []int
	for n := range s.names {
		ids = append(ids, n)
	}
	sort.Ints(ids)
	var list []*controller
	for _, n := range ids {
		name := s.names[n]
		key := strings.ToLower(name)
		if groups[key] == nil {
			c := &controller{Name: name, Protected: key == "apex gt"}
			groups[key] = c
			list = append(list, c)
		}
		c := groups[key]
		c.Versions = append(c.Versions, n)
	}
	out := make([]controller, len(list))
	for i, c := range list {
		out[i] = *c
	}
	return out
}

type catalogView struct {
	Generation  int          `json:"generation"`
	Controllers []controller `json:"controllers"`
}

func (s *server) view() catalogView { return catalogView{s.library.Generation, s.catalog()} }
func (s *server) snapshot() []byte {
	b, _ := json.Marshal(struct {
		State
		catalogView
	}{s.state, s.view()})
	return b
}
func (s *server) commit(r Rig, l libraryState) error {
	l.Generation++
	if err := store(s.path("current.json"), currentFile{r, l}); err != nil {
		return err
	}
	s.library = l
	s.published = r
	if s.names != nil {
		s.names[r.Revision] = modelName(r)
	}
	return nil
}
func (s *server) controllers(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	v := struct {
		catalogView
		Revision int `json:"revision"`
	}{s.view(), s.published.Revision}
	s.mu.Unlock()
	reply(w, 200, v)
}
func (s *server) getRevision(w http.ResponseWriter, r *http.Request) {
	n, _ := strconv.Atoi(r.PathValue("revision"))
	s.mu.Lock()
	_, ok := s.names[n]
	s.mu.Unlock()
	if !ok {
		http.NotFound(w, r)
		return
	}
	rig, err := s.revision(n)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	reply(w, 200, rig)
}
func (s *server) changeController(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision   int    `json:"revision"`
		Generation int    `json:"generation"`
		Confirm    string `json:"confirm"`
	}
	if !read(w, r, &body) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	l := s.library
	if s.active || s.stopping || body.Generation != l.Generation {
		http.Error(w, "Library changed or busy", 409)
		return
	}
	n := body.Revision
	name, ok := s.names[n]
	if !ok {
		http.NotFound(w, r)
		return
	}
	if r.Method == "DELETE" {
		if strings.EqualFold(name, "Apex GT") {
			http.Error(w, "Protected controller", 403)
			return
		}
		if n != s.published.Revision || !strings.EqualFold(body.Confirm, name) {
			http.Error(w, "Confirm current controller", 409)
			return
		}
		l.Archived = make(map[int]bool, len(s.library.Archived))
		for id := range s.library.Archived {
			l.Archived[id] = true
		}
		n = 0
		for id, label := range s.names {
			if strings.EqualFold(label, name) {
				l.Archived[id] = true
			}
			if strings.EqualFold(label, "Apex GT") && id > n {
				n = id
			}
		}
	}
	var next Rig
	var err error
	if n == 0 {
		// A custom Mac seed may have no Apex GT in its history.
		l.Latest++
		next = Rig{l.Latest, bundled("models/default.json")}
		err = store(s.path("revisions", fmt.Sprintf("%08d.json", next.Revision)), next)
	} else {
		next, err = s.revision(n)
	}
	if err != nil || s.commit(next, l) != nil {
		http.Error(w, "Controller unavailable", 500)
		return
	}
	for id := range l.Archived {
		delete(s.names, id)
	}
	s.state = State{Rig: next, Status: "idle"}
	s.sendLocked()
	w.WriteHeader(204)
}
