import test from "node:test";
import assert from "node:assert/strict";
import {
  arrangeLegacyOrder, fixDigitConsonantConfusion, homoglyphPairs,
  isBurmeseNumber, numberInWordSites, numeralPairs, reorderLegacySlots, visualOrder,
} from "../../B.Parser/architecture/@rule/legacy-order.js";
import { judgePageLines } from "../../B.Parser/architecture/@rule/judgement.js";

test("legacy layouts preserve kinzi, preposed vowels and zero-width markers", () => {
  assert.equal(arrangeLegacyOrder("သိဂင်္ီ"), "သိင်္ဂီ");
  assert.equal(arrangeLegacyOrder("သချင်္ာ"), "သင်္ချာ");
  assert.equal(arrangeLegacyOrder("အင်္ကျီ"), "အင်္ကျီ");
  assert.equal(arrangeLegacyOrder("သချင်္ာ\u200b"), "သင်္ချာ\u200b");
  assert.equal(arrangeLegacyOrder("\u1000\u102f\u102d"), "\u1000\u102f\u102d");
  assert.deepEqual(reorderLegacySlots(["ေ", "က"], { layout: "wininnwa" }), ["က", "ေ"]);
  assert.equal(visualOrder("ေက\u200b"), "ကေ\u200b");
});

test("digit and RA confusion repairs are structural, not blanket substitutions", () => {
  assert.equal(fixDigitConsonantConfusion("\u1040\u102d"), "\u101d\u102d");
  assert.equal(fixDigitConsonantConfusion("\u1040"), "\u1040");
  assert.equal(fixDigitConsonantConfusion("\u1041\u1040\u1042"), "\u1041\u1040\u1042");
  assert.equal(fixDigitConsonantConfusion("\u1045\u102d"), "\u1045\u102d");
  assert.equal(fixDigitConsonantConfusion("\u1045\u101b\u1000\u103a"), "\u1045\u101b\u1000\u103a");
  assert.equal(arrangeLegacyOrder("\u1040\u102f\u102d"), "\u101d\u102f\u102d");
});

test("homoglyph evidence excludes standalone numbers and letter-only pairs", () => {
  assert.equal(homoglyphPairs().length, 3);
  assert.deepEqual(numeralPairs().map(pair => pair.slice(0, 2)), [["\u101d", "\u1040"], ["\u101b", "\u1047"]]);
  assert.equal(isBurmeseNumber("\u1040\u1041\u1042"), true);
  assert.equal(isBurmeseNumber("\u101d\u102c\u1040"), false);
  assert.deepEqual(numberInWordSites("\u101d\u102c\u1040"), [[2, "\u101d\u102c\u1040"]]);
  assert.deepEqual(numberInWordSites("\u1040\u1041"), []);
  assert.deepEqual(numberInWordSites("\u1009\u1025\u103a"), []);
  const judgment = judgePageLines(["\u101d\u102c\u1040"], line => line);
  assert.equal(judgment.homoglyphSites, 1);
});
