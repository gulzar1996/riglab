import test from "node:test";
import assert from "node:assert/strict";
import { align } from "../src/ticker.ts";

test("ticker preserves matches and prefers them when edits tie", () => {
  assert.deepEqual(
    align("ARCADE", "RACING").filter(([a, b]) => a === b),
    [
      ["A", "A"],
      ["C", "C"],
    ],
  );
  assert.deepEqual(align("LL", "L"), [
    ["L", ""],
    ["L", "L"],
  ]);
  assert.deepEqual(align("WHEEL", "WHEELS").at(-1), ["", "S"]);
  assert.deepEqual(align("A", "B"), [["A", "B"]]);
  assert.deepEqual(align("", "AB"), [
    ["", "A"],
    ["", "B"],
  ]);
  assert.deepEqual(align("AB", ""), [
    ["A", ""],
    ["B", ""],
  ]);
});
