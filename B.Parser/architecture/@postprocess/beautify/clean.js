/*
(PDF 20) PDF branch, position 20 in the chain - text helper of the finishing step (PDF 19).
This module cleans finished Unicode Myanmar text (imposters, mark order, glued forms) and loads the master map data the cleanup rules use.
*/


































import { getEngineData } from "../../../_path.js";
import { loadMapJson } from "../../@core/runtime/json-map.js";
import { MARK_ORDER as PRIORITY, isIndex } from "../../@rule/mm-score.js";

// Reordering inside one cluster follows the modern Burmese syllable order
// (consonant, medials ျ ြ ွ ှ, then ေ, then the vowels above/below, then
// ံ ့ း). MARK_ORDER above is the Engine's own SLOT order - a keyboard/code
// order in which ေ sits at 2 and the medials at 19-22 - so sorting a
// cluster's marks by it turns ကြေ into ကေြ. Marks outside this table keep
// the Engine order.
const REORDER_PRIORITY = new Map([
  ["\u103b", 1], ["\u103c", 2], ["\u103d", 3], ["\u103e", 4],
  ["\u1031", 5], ["\u102d", 6], ["\u102e", 6], ["\u1032", 6],
  ["\u102f", 7], ["\u1030", 7],
  ["\u102b", 8], ["\u102c", 8],
  ["\u1036", 9], ["\u103a", 10], ["\u1037", 11], ["\u1038", 12],
]);

const reorderRank = (ch) => REORDER_PRIORITY.get(ch) ?? PRIORITY.get(ch);

const { readMasterJson } = await getEngineData();
let masterMapData = null;

export function getMasterMapData() {
  if (masterMapData !== null) return masterMapData;
  const data = readMasterJson()?.mapData;
  if (!data?.Priority || !Array.isArray(data.Glue) ||
      !Array.isArray(data.PUNCTUATION) || !data.IMPOSTER) {
    throw new Error("Engine master is missing normalization data");
  }
  masterMapData = data;
  return masterMapData;
}






let glue = null;
function getGlue() {
  if (glue === null) glue = new Set(getMasterMapData().Glue);
  return glue;
}








const REPLACEMENT = Symbol("replacement");

function buildImposterTrie(reps) {
  const trie = new Map();
  for (const [from, to] of reps) {
    let node = trie;
    for (const ch of from) {
      if (!node.has(ch)) node.set(ch, new Map());
      node = node.get(ch);
    }
    node.set(REPLACEMENT, to);
  }
  return trie;
}

let imposterMatcher = null;
function getImposterMatcher() {
  if (imposterMatcher !== null) return imposterMatcher;
  const reps = Object.values(getMasterMapData().IMPOSTER)
    .flatMap(({ imposters, correct }) => imposters.map((imposter) => [imposter, correct]));
  imposterMatcher = {
    trie: buildImposterTrie(reps),
    table: reps.every(([from]) => Array.from(from).length === 1) ? new Map(reps) : null,
  };
  return imposterMatcher;
}


















export function cleanImposters(t) {
  if (!t) return t;

  const { trie, table } = getImposterMatcher();
  if (table !== null) {
    let out = "";
    for (const ch of t) out += table.get(ch) ?? ch;
    return out;
  }

  const chars = Array.from(t);
  const n = chars.length;
  const out = [];
  let i = 0;
  while (i < n) {
    let node = trie;
    let j = i;
    let lastMatch = -1;
    let replacement = null;
    while (j < n && node.has(chars[j])) {
      node = node.get(chars[j]);
      j += 1;
      if (node.has(REPLACEMENT)) {
        lastMatch = j;
        replacement = node.get(REPLACEMENT);
      }
    }
    if (replacement !== null) {
      out.push(replacement);
      i = lastMatch;
    } else {
      out.push(chars[i]);
      i += 1;
    }
  }
  return out.join("");
}


















const PREBASE_MARKS = new Set(["\u1031", "\u103C"]);


const MEDIALS = new Set(["\u103B", "\u103C", "\u103D", "\u103E"]);

// A visual glyph run may put the whole medial cluster before its base (for
// example space + U+103C U+103D + base). U+1031/U+103C are the marks that can
// open such a run inside a word; at a boundary any orphaned medial run before
// a base belongs to that base.
const PREBASE_RUN_MARKS = new Set(["\u1031", ...MEDIALS]);

function startsAtBoundary(chars, i) {
  if (i === 0) return true;
  const prev = chars[i - 1];
  return prev === " " || prev === "\n" || prev === "\t" || prev === "\r"
    || (!isIndex(prev) && PRIORITY.get(prev) === undefined);
}

function prebaseRunEnd(chars, i) {
  const marks = startsAtBoundary(chars, i) || PREBASE_MARKS.has(chars[i])
    ? PREBASE_RUN_MARKS : PREBASE_MARKS;
  let j = i;
  while (j < chars.length && marks.has(chars[j])) j += 1;
  return j;
}
















const MEDIAL_HOSTS = {
  "\u103B": "\u1000\u1001\u1002\u1003\u1004\u1005\u1007\u100A\u100B\u100E\u100F\u1010\u1011\u1012\u1013\u1014\u1015\u1016\u1017\u1018\u1019\u101A\u101C\u101D\u101E\u101F",
  "\u103C": "\u1000\u1001\u1002\u1004\u1005\u100A\u1010\u1011\u1012\u1014\u1015\u1016\u1017\u1019\u101A",
  "\u103D": "\u1000\u1001\u1002\u1004\u1005\u1006\u1007\u100A\u100F\u1010\u1011\u1012\u1013\u1014\u1015\u1016\u1017\u1018\u1019\u101A\u101B\u101C\u101D\u101E\u101F",
  "\u103E": "\u1004\u1009\u100A\u100F\u1014\u1019\u101A\u101B\u101C\u101D\u1020",
};







export function medialFollows(medial, consonant) {
  const hosts = MEDIAL_HOSTS[medial];
  return hosts !== undefined && hosts.includes(consonant);
}




























let INVENTORY = null;
function inventory() {
  if (INVENTORY === null) {
    try {
      const d = loadMapJson("burmese-inventory.json");
      INVENTORY = new Set(d.syllables || []);
    } catch {
      INVENTORY = new Set();
    }
  }
  return INVENTORY;
}




function candidateIsReal(chars, j) {
  const inv = inventory();
  if (inv.size === 0) return true;
  const parts = [chars[j], "\u1031"];
  let seenConsonant = false;
  for (let k = j + 1; k < chars.length; k += 1) {
    const ch = chars[k];
    if (ch === " " || ch === "\n") break;
    if (isIndex(ch)) {
      if (seenConsonant) break;
      seenConsonant = true;
    }
    parts.push(ch);
  }
  return inv.has(reorderMarks(parts.join("")));
}

function opensCluster(chars, i) {
  const j = prebaseRunEnd(chars, i);
  if (j >= chars.length || !isIndex(chars[j])) return false;
  if (startsAtBoundary(chars, i)) return true;

  const prev = i > 0 ? chars[i - 1] : undefined;
  if (prev === undefined) return true;












  if (isIndex(prev) && MEDIALS.has(chars[i]) && !medialFollows(chars[i], prev)) return true;












  if (isIndex(prev) && chars[i] === "\u1031") {






















    if (!candidateIsReal(chars, j)) return false;
    const rank = PRIORITY.get(prev);
    return rank === undefined ? true : PRIORITY.get(chars[i]) < rank;
  }
  if (isIndex(prev)) return false;

















  // A mark that belongs EARLIER in the syllable than the mark before it
  // cannot attach backwards - it opens the next cluster. လာြ --> the ြ
  // cannot follow ာ, so it moves behind the base that comes next.
  const rank = reorderRank(prev);
  if (rank === undefined) return true;
  return reorderRank(chars[i]) < rank;
}


export function movePrebaseMarks(t) {
  if (!t || typeof t !== "string") return "";
  const chars = Array.from(t);
  const out = [];
  let i = 0;
  const n = chars.length;
  while (i < n) {
    const ch = chars[i];





    if (PREBASE_RUN_MARKS.has(ch) && opensCluster(chars, i)) {
      const end = prebaseRunEnd(chars, i);
      const marks = chars.slice(i, end);
      i = end;
      out.push(chars[i]);
      i += 1;


      out.push(...marks);
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
}


export function reorderMarks(t) {
  if (!t || typeof t !== "string") return "";

  const chars = Array.from(t);
  const out = [];
  let i = 0;
  const n = chars.length;




  while (i < n) {
    const ch = chars[i];
    if (isIndex(ch)) {
      out.push(ch);
      i += 1;







      const marks = [];
      const seenPriorities = new Set();
      while (i < n) {
        const nxt = chars[i];
        if (isIndex(nxt) || nxt === " " || nxt === "\n") break;
        const p = reorderRank(nxt);
        if (p === undefined) break;
        // Some input workflows deliberately emit two U+102F signs. Keep both
        // codepoints; neither is U+1030 and neither is proven overprinting.
        if (nxt === "\u102F" || !seenPriorities.has(p)) {
          seenPriorities.add(p);
          marks.push(nxt);
        }
        i += 1;
      }

      if (marks.length) {
        marks.sort((a, b) => reorderRank(a) - reorderRank(b));
        out.push(...marks);
      }
    } else {
      out.push(ch);
      i += 1;
    }
  }

  return out.join("");
}








































const ZAWCODE_PREBASE = new Set(["\u1031", "\u103B", "\u103C", "\u103D", "\u103E"]);

export function unmixZawCodeMarks(t) {
  if (!t || typeof t !== "string") return "";

  const chars = Array.from(t);
  const out = [];
  let carry = [];
  let i = 0;
  const n = chars.length;

  while (i < n) {
    const ch = chars[i];
    if (isIndex(ch)) {
      const base = ch;
      let marks = [...carry];
      carry = [];
      const seenPriorities = new Set(marks.map((m) => reorderRank(m)));
      let pointer = marks.reduce((mx, m) => Math.max(mx, reorderRank(m) ?? 0), 0);
      i += 1;



      let raBehindBase = false;
      while (i < n) {
        const nxt = chars[i];
        if (isIndex(nxt) || nxt === " " || nxt === "\n") break;
        const p = reorderRank(nxt);
        if (p === undefined) break;

        if ((nxt === "\u1031" || nxt === "\u103C") && p < pointer) {
          while (i < n && ZAWCODE_PREBASE.has(chars[i])) {
            carry.push(chars[i]);
            i += 1;
          }
          break;
        }

        if (nxt === "\u103C") raBehindBase = true;
        if (nxt === "\u102F" || !seenPriorities.has(p)) {
          seenPriorities.add(p);
          marks.push(nxt);
        }
        if (p > pointer) pointer = p;
        i += 1;
      }

      if (raBehindBase && i < n && isIndex(chars[i]) && marks.includes("\u1031")) {
        carry = marks.filter((m) => MEDIALS.has(m));
        marks = marks.filter((m) => !MEDIALS.has(m));
      }

      marks.sort((a, b) => reorderRank(a) - reorderRank(b));
      out.push(base, ...marks);
    } else if (ZAWCODE_PREBASE.has(ch) && (() => {
      let k = i;
      while (k < n && ZAWCODE_PREBASE.has(chars[k])) k += 1;
      return k < n && isIndex(chars[k]);
    })()) {
      carry.push(ch);
      i += 1;
    } else {
      out.push(...carry);
      carry = [];
      out.push(ch);
      i += 1;
    }
  }

  out.push(...carry);
  return out.join("");
}
























































const TRACE_U = "\u102F";
const TRACE_I = "\u102D";
const TRACE_ANUSVARA = "\u1036";
const TRACE_E = "\u1031";
const TRACE_RA = "\u103C";
const TRACE_ASAT = "\u103A";
const TRACE_AI = "\u1032";
const TRACE_DOT = "\u1037";
const TRACE_WA = "\u103D";
const TRACE_CARRIER = "\u1021";

export function retraceZawCodeMarks(t) {
  if (!t || typeof t !== "string") return "";

  let s = t.split(TRACE_I + TRACE_U + TRACE_ANUSVARA).join(TRACE_U + TRACE_ANUSVARA);
  s = s.split(TRACE_WA + TRACE_I + TRACE_AI + TRACE_DOT).join(TRACE_I + TRACE_DOT);





  let chars = Array.from(s);
  const paired = [];
  for (let i = 0; i < chars.length; i += 1) {
    if (chars[i] === TRACE_E && i + 2 < chars.length
      && isIndex(chars[i + 1]) && chars[i + 2] === TRACE_RA) {
      paired.push(chars[i + 1]);
      let j = i + 2;
      while (j < chars.length && MEDIALS.has(chars[j])) {
        paired.push(chars[j]);
        j += 1;
      }
      paired.push(TRACE_E);
      i = j - 1;
      continue;
    }
    paired.push(chars[i]);
  }




  chars = paired;
  const carried = [];
  for (let i = 0; i < chars.length; i += 1) {
    const standin = chars[i];
    const host = chars[i + 1];
    const isStandin = standin === "\u1004" || standin === "\u1006" || standin === "\u1000";
    if (isStandin && host !== undefined && isIndex(host)
      && medialFollows(TRACE_RA, host)
      && (standin !== "\u1000" || host === "\u1000")
      && (standin !== "\u1006" || host === "\u1000")
      && chars[i + 2] !== TRACE_RA
      && chars[i + 2] !== TRACE_ASAT) {
      carried.push(host, TRACE_RA);
      i += 1;
      continue;
    }
    carried.push(standin);
  }

  return reorderMarks(carried.join(""));
}

















export function settleZawCodeAhE(t) {
  if (!t || typeof t !== "string") return "";
  const chars = Array.from(t);
  const out = [];
  for (let i = 0; i < chars.length; i += 1) {
    if (chars[i] === TRACE_E && out.length && out[out.length - 1] === TRACE_CARRIER
      && i + 1 < chars.length && isIndex(chars[i + 1])) {
      out.push(chars[i + 1]);
      let j = i + 2;
      while (j < chars.length && MEDIALS.has(chars[j])) {
        out.push(chars[j]);
        j += 1;
      }
      out.push(TRACE_E);
      i = j - 1;
      continue;
    }
    out.push(chars[i]);
  }
  return reorderMarks(out.join(""));
}














function replaceLoneSurrogates(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      } else {
        out += "\uFFFD";
      }
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += text[i];
    }
  }
  return out;
}


export function normalizeText(t) {
  if (!t || typeof t !== "string") return "";
  const glue = getGlue();
  let out = "";
  for (const ch of replaceLoneSurrogates(t).normalize("NFC")) {
    if (!glue.has(ch)) out += ch;
  }
  return out;
}














export function orderText(t) {
  return dropImpossibleMarks(reorderMarks(movePrebaseMarks(normalizeText(t))));
}








export function cleanupText(t) {
  return dropImpossibleMarks(reorderMarks(cleanImposters(normalizeText(t))));
}

// Phase 2 is the Engine's normalize pass, not another lane-specific
// beautify rule. It runs after every lane's own conversion (including OCR,
// pass-through, and unknown text): NFC/glue removal, imposter replacement,
// then the Engine Priority ordering. Keep this separate from orderText();
// stage 1 owns pre-base movement and syllable inventory, while this pass does
// not reattach a prebase vowel or consult that inventory.
export function normalizePhase2(t) {
  if (!t || typeof t !== "string") return "";
  const text = cleanImposters(normalizeText(t));
  const priority = getMasterMapData().Priority;
  const bases = new Set([
    ...Array.from({ length: 0x1022 - 0x1000 }, (_, i) => String.fromCodePoint(0x1000 + i)),
    "\u1025", "\u1027",
  ]);
  const out = [];
  let i = 0;
  const n = text.length;
  while (i < n && (text[i] === " " || text[i] === "\t")) out.push(text[i++]);
  while (i < n) {
    const ch = text[i];
    if (bases.has(ch)) {
      out.push(ch);
      i += 1;
      const marks = [];
      const seen = new Set();
      while (i < n && !bases.has(text[i]) && Object.hasOwn(priority, text[i])) {
        const p = priority[text[i]];
        if (!seen.has(p)) {
          seen.add(p);
          marks.push(text[i]);
        }
        i += 1;
      }
      if (marks.length > 1) marks.sort((a, b) => priority[a] - priority[b]);
      out.push(...marks);
      continue;
    }
    out.push(ch);
    i += 1;
  }
  // Only the detached base + asat head loses its preceding space. Other
  // spaces, including a space before an ordinary dependent mark, survive.
  return out.join("").replace(
    /(?<=[\u1000-\u1021\u1025\u1027\u102b-\u103e]) +(?=[\u1000-\u1021\u1025\u1027]\u103a[\u1037\u1038]?)/gu,
    "",
  );
}


























const AFTER_E_IMPOSSIBLE = new Set([
  "\u102D",
  "\u102F",
  "\u1030",
  "\u1036",
]);

export function dropImpossibleMarks(t) {
  if (!t || typeof t !== "string") return "";
  const chars = Array.from(t);
  const out = [];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    out.push(ch);
    if (ch !== "\u1031") continue;
    let j = i + 1;
    while (j < chars.length && AFTER_E_IMPOSSIBLE.has(chars[j])) j += 1;
    const following = chars.slice(i + 1, j);
    // A doubled short-u workflow is evidence, not an automatically removable
    // duplicate or a spelling of U+1030. Leave that uncertain run untouched.
    if (following.filter((mark) => mark === "\u102F").length >= 2) out.push(...following);
    i = j - 1;
  }
  return out.join("");
}
