package main

import (
	"log"
	"os"
	"strings"
	"testing"
)

func TestModelChanges(t *testing.T) {
	var out strings.Builder
	seed := modelLines([]byte(`{"name":"A","limit":180}`))
	r := &changeReporter{out: &out, previous: seed}
	r.report("draft.json", []byte(`{ "limit":180.0, "name":"A" }`))
	if out.Len() != 0 {
		t.Fatal("formatting produced a diff")
	}
	draft := []byte(`{"limit":180,"name":"B"}`)
	r.report("draft.json", draft)
	r.report("draft.json", draft)
	r.report("final.json", draft)
	if got := out.String(); got != "[Agent] Editing draft.json (+1 -1)\n-   \"name\": \"A\"\n+   \"name\": \"B\"\n" {
		t.Fatal(got)
	}
	out.Reset()
	final := []byte(`{"limit":90,"name":"B"}`)
	r.report("final.json", final)
	if got := out.String(); !strings.Contains(got, "final.json (+1 -1)") || strings.Contains(got, "name") {
		t.Fatal(got)
	}
	out.Reset()
	r.previous = seed
	r.color = true
	r.report("final.json", final)
	if got := out.String(); !strings.Contains(got, "final.json (+2 -2)") || !strings.Contains(got, "\033[31m-") || !strings.Contains(got, "\033[32m+") {
		t.Fatal(got)
	}
}

func TestModelChangeLimit(t *testing.T) {
	var out strings.Builder
	r := &changeReporter{out: &out, previous: modelLines([]byte("[]"))}
	change := r.report("draft.json", []byte("["+strings.Repeat("1,", 49)+"1]"))
	if change == nil || len(change.Lines) != 40 || change.Added+change.Removed != 53 {
		t.Fatalf("unexpected screen diff: %+v", change)
	}
	if got := out.String(); strings.Count(got, "\n") != 42 || !strings.Contains(got, "13 changed lines omitted") {
		t.Fatal(got)
	}
}

func TestRedirectedReporter(t *testing.T) {
	f, err := os.CreateTemp(t.TempDir(), "log")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	defer log.SetOutput(log.Writer())
	log.SetOutput(f)
	r := terminalReporter([]byte(`{"limit":90}`))
	change := r.report("draft.json", []byte(`{"limit":180}`))
	if change == nil || change.Added != 1 || change.Removed != 1 || strings.Join(change.Lines, "|") != `- "limit": 90|+ "limit": 180` {
		t.Fatalf("bad preview: %+v", change)
	}
	if info, err := f.Stat(); err != nil || info.Size() != 0 {
		t.Fatal("redirected logs must not include model changes")
	}
}
