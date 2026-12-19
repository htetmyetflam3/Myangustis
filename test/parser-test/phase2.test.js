import test from "node:test";
import assert from "node:assert/strict";
import { normalizePhase2 } from "../../B.Parser/architecture/@postprocess/beautify/clean.js";

test("phase-2 cleanup sorts marks after every engine base, not only two exceptions", () => {
  for (const base of ["\u1000", "\u1021", "\u1025", "\u1027"]) {
    assert.equal(normalizePhase2(`${base}\u102c\u102d`), `${base}\u102d\u102c`);
  }
  // U+1022 is deliberately outside the engine base range and stays opaque.
  assert.equal(normalizePhase2("\u1022\u102c\u102d"), "\u1022\u102c\u102d");
});

test("phase-2 cleanup retains the reference asat and space behavior", () => {
  assert.equal(normalizePhase2("က\u1037\u103a"), "က\u103a\u1037");
  assert.equal(normalizePhase2("A က\u103a"), "A က\u103a");
});
