import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { parseToUnicodeStream } from "../../B.Parser/architecture/@core/pdf/method/pdfencoding/decoding.js";
import { DocumentDecoding, FontDecoder } from "../../B.Parser/architecture/@core/pdf/method/decoder.js";
import {
  CmapIdentityMap, glyphNameToUnicode, IDENTITY, mapCode,
} from "../../B.Parser/architecture/@core/pdf/method/unicode/cmap/cmap.js";
import {
  finishPageToFile, joinSplitMarkSpaces,
} from "../../B.Parser/architecture/@core/runtime/finalized-cmap.js";
import { normalizeText } from "../../B.Parser/architecture/@postprocess/beautify/clean.js";
import { hasOnlyUnicodeFonts, isUnicodeFont } from "../../B.Parser/architecture/@rule/detect.js";


test("array bfrange tokens do not create scalar ranges", () => {
  const mapping = parseToUnicodeStream(Buffer.from(
    "begincmap\n"
    + "1 beginbfchar <0033> <0050> endbfchar\n"
    + "1 beginbfrange <0086> <0088> <1000> endbfrange\n"
    + "1 beginbfrange <00B3> <00B7> "
    + "[<0020> <102E> <102D102F> <1030> <1010>] endbfrange\n"
    + "endcmap",
    "latin1",
  ));

  assert.equal(mapping.get(0x33), "P");
  assert.deepEqual([0x86, 0x87, 0x88].map((code) => mapping.get(code)), ["က", "ခ", "ဂ"]);
  assert.deepEqual(
    [0xb3, 0xb4, 0xb5, 0xb6, 0xb7].map((code) => mapping.get(code)),
    [" ", "ီ", "ို", "ူ", "တ"],
  );
});


test("scalar bfrange destinations increment UTF-16BE bytes", () => {
  const astral = parseToUnicodeStream(Buffer.from(
    "beginbfrange <0001> <0002> <D83DDE00> endbfrange", "latin1",
  ));
  assert.equal(astral.get(1), "😀");
  assert.equal(astral.get(2), "😁");

  const ligature = parseToUnicodeStream(Buffer.from(
    "beginbfrange <0001> <0002> <00660069> endbfrange", "latin1",
  ));
  assert.equal(ligature.get(1), "fi");
  assert.equal(ligature.get(2), "fj");
});


test("numeric glyph evidence rejects category-C values but explicit ToUnicode strings do not", () => {
  assert.equal(mapCode(new Map([[1, 0xe000]]), 1), null);
  assert.equal(mapCode(new Map([[1, 0x0000]]), 1), null);
  assert.equal(mapCode(new Map([[1, "\uE000"]]), 1), "\uE000");
  assert.equal(mapCode(new CmapIdentityMap(), 0xe000), null);
  assert.equal(mapCode(IDENTITY, 0xd800), null);
});


test("conflicting space recovery only overrides actual space entries", () => {
  const mapping = parseToUnicodeStream(Buffer.from(
    "begincmap\n"
    + "5 beginbfchar <0001> <0020> <0002> <0020> <0003> <0020> <0004> <0020> <0005> <0020> endbfchar\n"
    + "1 beginbfchar <01B3> <103C102D102F> endbfchar\n"
    + "endcmap",
    "latin1",
  ));
  const ownGids = new Map([
    [1, 66], [2, 67], [3, 68], [4, 69], [5, 0xe000], [0x1b3, 0xe2f1],
  ]);
  ownGids.direct = new Map(ownGids);
  ownGids.ambiguous = new Set();
  const decoder = new FontDecoder("F", {
    subtype: "Type0", isCid: true, toUnicode: mapping, ownGids,
    doc: new DocumentDecoding("font"),
  });

  assert.equal(decoder.conflictingSpaceMap, true);
  assert.equal(decoder.decodeCode(1, 1, 2), "B");
  assert.equal(decoder.decodeCode(5, 5, 2), " ");
  assert.equal(decoder.decodeCode(0x1b3, 0x1b3, 2), "\u103C\u102D\u102F");
});


test("private-use glyph mappings produce placeholders and accept Buffer input", () => {
  const decoder = new FontDecoder("F", {
    isCid: true, ownGids: new Map([[1, 0xe000]]), doc: new DocumentDecoding("font"),
  });
  assert.equal(decoder.decodeCode(1, 1, 2), null);
  assert.equal(decoder.decode(Buffer.from([0, 1])), "[0001]");

  const explicitMapping = parseToUnicodeStream(Buffer.from(
    "beginbfchar <0001> <E000> endbfchar", "latin1",
  ));
  const explicit = new FontDecoder("F", {
    isCid: true, toUnicode: explicitMapping, doc: new DocumentDecoding("font"),
  });
  assert.equal(explicit.decodeCode(1, 1, 2), "\uE000");
});


test("algorithmic glyph names preserve UTF-16 sequences and reject lone surrogates", () => {
  assert.equal(glyphNameToUnicode("uni00660069"), "fi");
  assert.equal(glyphNameToUnicode("uniD83DDE00"), "😀");
  assert.equal(glyphNameToUnicode("uniD83D"), null);
});


test("registered Unicode font names include named style variants", () => {
  assert.equal(isUnicodeFont("Pyidaungsu-Bold"), true);
  assert.equal(isUnicodeFont("Pyidaungsu"), true);
  assert.equal(isUnicodeFont("Pyidaung"), false);
  assert.equal(hasOnlyUnicodeFonts(new Set(["Pyidaungsu-Bold"])), true);
});


test("registered Unicode PDF text joins spaces before dependent marks", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "unicode-font-spacing-"));
  const finish = (text, fontNames) => {
    const store = { *lines() { yield [0, 0, 10, text]; } };
    const result = finishPageToFile(store, {
      directory, parsingPath: "font-cmap", fontNames,
    });
    try {
      return { decision: result.decision, text: [...result.text.chunks()].join("") };
    } finally {
      result.text.close();
    }
  };
  try {
    assert.equal(joinSplitMarkSpaces("ကွန်ပ  ျူတာ"), "ကွန်ပျူတာ");
    const registered = finish("ကွန်ပ ျူတာ", new Set(["Pyidaungsu-Bold"]));
    assert.equal(registered.text, "ကွန်ပျူတာ");
    const unknown = finish("ကွန်ပ ျူတာ", new Set());
    assert.equal(unknown.text, "ကွန်ပ ျူတာ");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});


test("registered Unicode fonts can take the ZawCode ordering lane", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "unicode-font-zawcode-"));
  const text = "ာ်ာကေိာြချဦဉေဦသေရာြငိဂဉဉ့ပဂ့ရ";
  const store = { *lines() { yield [0, 0, 10, text]; } };
  let result;
  try {
    result = finishPageToFile(store, {
      directory, parsingPath: "font-cmap", fontNames: new Set(["Pyidaungsu-Bold"]),
    });
    const finished = [...result.text.chunks()].join("");
    assert.equal(result.decision, "zawcode");
    assert.notEqual(finished, text);
  } finally {
    result?.text.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});


test("normalization replaces lone surrogates without damaging valid pairs", () => {
  assert.equal(normalizeText("\uD835"), "\uFFFD");
  assert.equal(normalizeText("\uD83D\uDE00"), "😀");
});
