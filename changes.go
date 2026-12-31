package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"strings"
	"time"
	"unicode"

	"github.com/sergi/go-diff/diffmatchpatch"
	"golang.org/x/term"
)

type modelChange struct {
	File    string   `json:"file"`
	Added   int      `json:"added"`
	Removed int      `json:"removed"`
	Lines   []string `json:"lines"`
}

type changeReporter struct {
	out      io.Writer
	previous string
	color    bool
}

// Service logs, redirected output and the Mac app's pipes get no model diffs.
func terminalReporter(model []byte) *changeReporter {
	f, ok := log.Writer().(*os.File)
	if !ok || !term.IsTerminal(int(f.Fd())) {
		return &changeReporter{previous: modelLines(model)}
	}
	return &changeReporter{f, modelLines(model), os.Getenv("NO_COLOR") == "" && os.Getenv("TERM") != "dumb"}
}

// Compare stable, sorted JSON even when the agent writes minified snapshots.
func modelLines(model []byte) string {
	var v any
	if json.Unmarshal(model, &v) != nil {
		return ""
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return ""
	}
	return string(b) + "\n"
}

// Only pass validated snapshots and fixed output filenames here.
func (r *changeReporter) report(name string, model []byte) *modelChange {
	next := modelLines(model)
	if next == "" || next == r.previous {
		return nil
	}
	d := diffmatchpatch.New()
	d.DiffTimeout = 50 * time.Millisecond
	before, after, lines := d.DiffLinesToRunes(r.previous, next)
	r.previous = next
	changes := d.DiffCharsToLines(d.DiffMainRunes(before, after, false), lines)
	const limit = 40
	const width = 20 // Leave room for the sign and space on the robot screen.
	summary := &modelChange{File: name}
	var body strings.Builder
	added, removed, shown := 0, 0, 0
	for _, change := range changes {
		if change.Type == diffmatchpatch.DiffEqual {
			continue
		}
		count := strings.Count(change.Text, "\n")
		sign, color := "-", "\033[31m"
		if change.Type == diffmatchpatch.DiffInsert {
			sign, color = "+", "\033[32m"
			added += count
		} else {
			removed += count
		}
		for line := range strings.SplitSeq(strings.TrimSuffix(change.Text, "\n"), "\n") {
			if shown == limit {
				break
			}
			// Labels can contain invisible direction or terminal control characters.
			line = strings.Map(func(c rune) rune {
				if !unicode.IsPrint(c) {
					return '�'
				}
				return c
			}, line)
			compact := []rune(strings.TrimSpace(line))
			if len(compact) > width {
				compact = append(compact[:width-1], '…')
			}
			summary.Lines = append(summary.Lines, sign+" "+string(compact))
			shown++
			if r.out == nil {
				continue
			}
			if r.color {
				body.WriteString(color)
			}
			body.WriteString(sign + " " + line)
			if r.color {
				body.WriteString("\033[0m")
			}
			body.WriteByte('\n')
		}
	}
	summary.Added, summary.Removed = added, removed
	if r.out == nil {
		return summary
	}
	if omitted := added + removed - shown; omitted > 0 {
		fmt.Fprintf(&body, "… %d changed lines omitted\n", omitted)
	}
	fmt.Fprintf(r.out, "[Agent] Editing %s (+%d -%d)\n%s", name, added, removed, body.String())
	return summary
}
