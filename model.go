package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

//go:embed web/dist models/*
var assets embed.FS

func bundled(path string) []byte {
	b, err := assets.ReadFile(path)
	if err != nil {
		panic(err)
	}
	return b
}

var schema = func() *jsonschema.Schema {
	c := jsonschema.NewCompiler()
	// An absolute resource ID keeps schema lookup independent of the working directory.
	const name = "https://riglab.invalid/rig.schema.json"
	v, err := jsonschema.UnmarshalJSON(bytes.NewReader(bundled("models/rig.schema.json")))
	if err != nil {
		panic(err)
	}
	if err = c.AddResource(name, v); err != nil {
		panic(err)
	}
	return c.MustCompile(name)
}()

type part struct {
	Shape, Mat, Label string
	At, Rot           vec
	Control           *struct {
		ID, Kind string
		Button   float64
	}
	Size         []float64
	Points       [][3]float64
	Moving, Grip bool
	Children     []part
}

const maxModel = 128 << 10

func validate(b []byte) error { return checkModel(b, true) }

// Previously committed designs must remain loadable after tightening design checks.
func checkModel(b []byte, geometry bool) error {
	if len(b) > maxModel {
		return errors.New("model exceeds 128 KiB")
	}
	var doc struct {
		Type    string
		Limit   float64
		Palette map[string]any
		Parts   []part
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		return err
	}
	var value any
	if err := json.Unmarshal(b, &value); err != nil {
		return err
	}
	if err := schema.Validate(value); err != nil {
		return err
	}
	count, joints, grips := 0, 0, 0
	ids := map[string]bool{}
	var visit func([]part, int, bool) error
	visit = func(parts []part, depth int, moving bool) error {
		for _, p := range parts {
			count++
			if count > 128 || depth > 8 {
				return errors.New("excessive hierarchy")
			}
			if c := p.Control; c != nil {
				if ids[c.ID] || p.Grip || p.Shape == "group" || p.Shape == "text" || (c.Kind == "pedal" && c.Button != 6 && c.Button != 7) {
					return errors.New("invalid or duplicate control")
				}
				ids[c.ID] = true
			}
			if p.Moving {
				joints++
				if p.Shape != "group" || depth != 1 {
					return errors.New("joint must be a top-level group")
				}
			}
			if p.Shape == "group" {
				if len(p.Children) == 0 || p.Grip {
					return errors.New("invalid group")
				}
			} else {
				_, ok := doc.Palette[p.Mat]
				dims := map[string]int{"box": 3, "sphere": 3, "cylinder": 2, "ring": 2, "tube": 1, "plate": 1, "text": 2}
				if !ok || len(p.Size) != dims[p.Shape] || len(p.Children) != 0 {
					return fmt.Errorf("invalid %s material, size or children", p.Shape)
				}
				if p.Shape == "tube" && len(p.Points) < 2 || p.Shape == "plate" && len(p.Points) < 3 {
					return errors.New("missing profile")
				}
				if p.Shape == "text" && p.Label == "" {
					return errors.New("missing label")
				}
				if p.Shape == "tube" {
					for i := 1; i < len(p.Points); i++ {
						if p.Points[i-1] == p.Points[i] {
							return errors.New("repeated path point")
						}
					}
				}
				if p.Grip {
					if !moving || p.Shape == "text" {
						return errors.New("invalid grip")
					}
					grips++
				}
			}
			if err := visit(p.Children, depth+1, moving || p.Moving); err != nil {
				return err
			}
		}
		return nil
	}
	if err := visit(doc.Parts, 1, false); err != nil {
		return err
	}
	if joints != 1 || grips == 0 {
		return errors.New("need one moving group with at least one grip")
	}
	if geometry {
		return checkGeometry(doc.Type, doc.Limit, doc.Parts)
	}
	return nil
}

// Write beside the target so publication is a single same-filesystem rename.
func store(path string, value any) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(value)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
