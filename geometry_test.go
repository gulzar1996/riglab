package main

import (
	"os"
	"strings"
	"testing"
)

func TestGeometryFixtures(t *testing.T) {
	for _, name := range []string{"models/default.json", "web/tests/flight.json", "web/tests/arcade.json"} {
		b, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if err := validate(b); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestGeometryChecks(t *testing.T) {
	b, err := os.ReadFile("web/tests/arcade.json")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, from, to, want string }{
		{"small grip", "40,40,40", "8,8,8", "leverage"},
		{"low grip", "0,84,0", "0,10,0", "leverage"},
		{"remote grip", "0,84,0", "0,500,0", "reach"},
		{"tiny buttons", "14,10", "3,10", "larger contact"},
		{"remote controls", "114,5,0", "500,5,0", "reach"},
		{"backward controls", "114,5,0],\"rot\":[-90", "114,5,0],\"rot\":[180", "facing away"},
		{"buried controls", "114,5,0", "114,-10,0", "obstructed"},
		{"crowded buttons", "-34,0,0", "-24,0,0", "overlaps"},
		{"cover above W", `"parts":[`, `"parts":[{"shape":"box","mat":"body","size":[20,2,20],"at":[114,25,-34]},`, "obstructed"},
		{"tilted collision", `"parts":[`, `"parts":[{"shape":"box","mat":"body","size":[14,20,16],"at":[29,79,0]},`, "collides"},
		{"duplicate", `"parts":[`, `"parts":[{"shape":"box","mat":"body","size":[300,34,148],"at":[70,-17,0]},`, "duplicates"},
		{"overlap", `"parts":[`, `"parts":[{"shape":"box","mat":"body","size":[300,34,148],"at":[100,-17,0]},`, "overlaps"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := []byte(strings.Replace(string(b), tc.from, tc.to, 1))
			if err := validate(data); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected %s, got %v", tc.want, err)
			}
			if err := checkModel(data, false); err != nil {
				t.Fatalf("legacy load: %v", err)
			}
		})
	}
}
