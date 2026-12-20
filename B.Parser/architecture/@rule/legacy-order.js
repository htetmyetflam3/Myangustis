/*
Legacy visual-order slots and shared-glyph evidence.

This is the code-page rule, not the generic Unicode cleanup pass. The selected
layout determines which leading slots move; the shared glyph helpers only
report evidence and never guess a dictionary repair.
*/
import { loadMapJson } from "../@core/runtime/json-map.js";
import { MARKS } from "./mm-score.js";
import { arrangeZawCodeOrder } from "../@postprocess/beautify/zawcode-order.js";

const HOMOGLYPHS = loadMapJson("homoglyphs.json");
const INVENTORY = loadMapJson("burmese-inventory.json");
const LEGACY_BASES = new Set([...INVENTORY.consonants, "၎"]);
const MM_RUN = /[\u1000-\u1049\u105a-\u109f]+/gu;
const ONLY_DIGITS = /^[\u1040-\u1049]+$/u;

export function homoglyphPairs() {
  return HOMOGLYPHS.pairs.map((pair) => [...pair]);
}

export function numeralPairs() {
  return homoglyphPairs().filter((pair) => ONLY_DIGITS.test(pair[1]));
}

export function isBurmeseNumber(token) {
  return typeof token === "string" && ONLY_DIGITS.test(token);
}

export function numberInWordSites(text) {
  const input = String(text ?? "");
  const sites = [];
  for (const match of input.matchAll(MM_RUN)) {
    const token = match[0];
    if (isBurmeseNumber(token)) continue;
    const digits = new Set(numeralPairs().map((pair) => pair[1]));
    [...token].forEach((char, offset) => {
      if (digits.has(char)) sites.push([match.index + offset, token]);
    });
  }
  return sites;
}

function letterOrMark(ch) {
  if (!ch) return false;
  const cp = ch.codePointAt(0);
  return (cp >= 0x1000 && cp <= 0x1021) || ch === "\u1025" || ch === "\u1027"
    || ch === "\u1039" || MARKS.has(ch);
}

function digit(ch) {
  return Boolean(ch) && ch >= "\u1040" && ch <= "\u1049";
}

// A digit cannot carry a dependent mark. Structural evidence restores the
// consonant in the two unambiguous cases; a real run of digits is unchanged.
export function fixDigitConsonantConfusion(text) {
  const input = String(text ?? "");
  const out = [...input];
  for (let i = 0; i < out.length; i += 1) {
    const after = out[i + 1] ?? "";
    const before = i ? out[i - 1] : "";
    if (out[i] !== "\u1040") continue;
    if (MARKS.has(after) || (letterOrMark(before) && letterOrMark(after))) {
      out[i] = "\u101d";
    } else if (!digit(before) && !letterOrMark(before)
      && after >= "\u1000" && after <= "\u1021") {
      out[i] = "\u101d";
    }
  }
  let textNow = out.join("");
  // RA and digit seven share a shape. Resolve a run from either end without
  // consuming a following letter/mark (for example, five days).
  for (let pass = 0; pass < 3; pass += 1) {
    const chars = [...textNow];
    let changed = false;
    for (let i = 0; i < chars.length; i += 1) {
      if (chars[i] !== "\u101b") continue;
      const before = i ? chars[i - 1] : "";
      const after = chars[i + 1] ?? "";
      if ((digit(before) || digit(after))
        && (!letterOrMark(after) || digit(after) || after === "\u101b")) {
        chars[i] = "\u1047";
        changed = true;
      }
    }
    textNow = chars.join("");
    if (!changed) break;
  }
  return textNow;
}

// Preserve U+200B at its original offsets while using the ZawCode slot swap.
export function visualOrder(text) {
  const input = String(text ?? "");
  const marks = [];
  [...input].forEach((ch, i) => { if (ch === "\u200b") marks.push([i, ch]); });
  if (!marks.length) return arrangeZawCodeOrder(input);
  const swapped = [...arrangeZawCodeOrder([...input].filter((ch) => ch !== "\u200b").join(""))];
  for (const [i, ch] of marks) swapped.splice(Math.min(i, swapped.length), 0, ch);
  return swapped.join("");
}

export function reorderLegacySlots(inputSlots, { layout = "wininnwa" } = {}) {
  if (!Array.isArray(inputSlots) && !ArrayBuffer.isView(inputSlots)) {
    throw new TypeError("Expected non-empty Unicode slots");
  }
  if (!inputSlots.length || inputSlots.some((slot) => typeof slot !== "string" || !slot)) {
    throw new TypeError("Expected non-empty Unicode slots");
  }
  const slots = [...inputSlots];
  const zawcode = String(layout).toLowerCase() === "zawcode";
  const isBase = (slot) => LEGACY_BASES.has(slot);
  const isRa = (slot) => slot === "\u103c"
    || (zawcode && /^\u103c[\u103d\u103e]+$/u.test(slot));
  const isYa = (slot) => slot === "\u103b"
    || (zawcode && /^\u103b[\u103d\u103e]+$/u.test(slot));
  const markSummary = (start) => {
    let ra = false;
    let ya = false;
    for (const slot of slots.slice(start, 8)) {
      if ([...slot].some((ch) => ch === "\u1039" || ch < "\u102b" || ch > "\u103e")) break;
      ra ||= slot.includes("\u103c");
      ya ||= slot.includes("\u103b");
    }
    return [ra, ya];
  };

  if (slots.length >= 3 && slots[0] === "\u1031" && isRa(slots[1]) && isBase(slots[2])) {
    if (zawcode && markSummary(3)[1]) return slots;
    return [slots[2], slots[1], slots[0], ...slots.slice(3)];
  }
  if (slots.length >= 2 && isRa(slots[0]) && isBase(slots[1])) {
    if (zawcode && markSummary(2)[1]) return slots;
    return [slots[1], slots[0], ...slots.slice(2)];
  }
  if (slots.length < 2 || slots[0] !== "\u1031" || !isBase(slots[1])) return slots;
  if (zawcode) {
    const [seenRa, seenYa] = markSummary(2);
    if (seenRa && seenYa) return slots;
  }

  let ya = slots.length > 2 && isYa(slots[2]) ? 2 : -1;
  if (ya < 0 && zawcode) {
    for (let i = 2; i < Math.min(8, slots.length); i += 1) {
      const slot = slots[i];
      if (isYa(slot)) { ya = i; break; }
      if ([...slot].some((ch) => ch === "\u1039" || ch === "\u103c"
        || ch < "\u102b" || ch > "\u103e")) break;
    }
  }
  if (ya >= 0) {
    return [slots[1], slots[ya], slots[0], ...slots.slice(2, ya), ...slots.slice(ya + 1)];
  }
  if (zawcode) {
    let end = 2;
    while (end < slots.length && /^[\u103d\u103e]+$/u.test(slots[end])) end += 1;
    if (end > 2) return [slots[1], ...slots.slice(2, end), slots[0], ...slots.slice(end)];
  }
  return [slots[1], slots[0], ...slots.slice(2)];
}

export function reorderZawcodeText(text, { layout = "zawcode" } = {}) {
  if (typeof text !== "string") throw new TypeError("Expected text");
  const chars = [...text];
  const out = [];
  const markSpan = (start, limit) => {
    let end = start;
    let seenRa = false;
    let seenYa = false;
    while (end < Math.min(limit, chars.length)) {
      const ch = chars[end];
      if (ch === "\u103a" || ch < "\u102b" || ch > "\u103e") break;
      seenRa ||= ch === "\u103c";
      seenYa ||= ch === "\u103b";
      end += 1;
    }
    return [end, seenRa, seenYa];
  };

  let i = 0;
  while (i < chars.length) {
    const hasE = chars[i] === "\u1031";
    const ra = hasE ? i + 1 : i;
    if (ra < chars.length && chars[ra] === "\u103c") {
      let base = ra + 1;
      while (base < chars.length && (chars[base] === "\u102f" || chars[base] === "\u102e")) base += 1;
      if (base < chars.length && LEGACY_BASES.has(chars[base])) {
        const [end, , seenYa] = markSpan(base + 1, i + 8);
        if (seenYa) {
          out.push(...chars.slice(i, end));
          i = end;
          continue;
        }
        const medial = chars.slice(ra, base).join("");
        const slots = hasE ? ["\u1031", medial, chars[base]] : [medial, chars[base]];
        out.push(...reorderLegacySlots(slots, { layout }));
        i = base + 1;
        continue;
      }
    }
    if (hasE && i + 1 < chars.length && LEGACY_BASES.has(chars[i + 1])) {
      const [spanEnd, seenRa, seenYa] = markSpan(i + 2, i + 8);
      if (seenRa && seenYa) {
        out.push(...chars.slice(i, spanEnd));
        i = spanEnd;
        continue;
      }
      let ya = -1;
      for (let j = i + 2; j < Math.min(i + 8, chars.length); j += 1) {
        const ch = chars[j];
        if (ch === "\u103b") { ya = j; break; }
        if (ch === "\u103a" || ch === "\u103c" || ch < "\u102b" || ch > "\u103e") break;
      }
      let end = i + 2;
      let slots;
      if (ya >= 0) {
        end = ya + 1;
        while (end < chars.length && (chars[end] === "\u102f" || chars[end] === "\u102e")) end += 1;
        slots = [chars[i], chars[i + 1], ...chars.slice(i + 2, ya), chars.slice(ya, end).join("")];
      } else {
        while (end < chars.length && (chars[end] === "\u102f" || chars[end] === "\u102e")) end += 1;
        slots = chars.slice(i, end);
      }
      out.push(...reorderLegacySlots(slots, { layout }));
      i = end;
      continue;
    }
    out.push(chars[i]);
    i += 1;
  }
  return out.join("");
}

const PREPOSED = /((?:\u1031?\u103c[\u102f\u102e]+)|[\u103c\u1031]+)([\u1000-\u1021\u101d\u1047\u1048])(\u1004\u103a\u1039)?((?:\u103a[\u1000-\u1021])*)/gu;

export function arrangeLegacyOrder(text, { layout = null } = {}) {
  if (typeof text !== "string") throw new TypeError("Expected text");
  let result = layout === "wininnwa" || layout === "ayar"
    ? reorderZawcodeText(text, { layout })
    : visualOrder(text);
  // A combined kinzi/vowel glyph can precede medials in legacy order.
  result = result.replace(/([\u1000-\u1021])(\u1004\u103a\u1039)([\u102d\u102e\u1036])([\u103b\u103c\u102f\u102e]+)/gu,
    "$1$2$4$3");
  // One left-to-right pass, including the whole cluster. Two passes can move
  // the same preposed vowel twice in a stacked sequence.
  result = result.replace(PREPOSED, (match, vowel, base, kinzi, stacked) => {
    if (vowel.startsWith("\u1031\u103c") && /[\u102f\u102e]/.test(vowel)) {
      vowel = vowel.slice(1) + "\u1031";
    }
    return (kinzi || "") + base + (stacked || "") + vowel;
  });
  // An unattached kinzi belongs to the cluster on its left.
  result = result.replace(/([\u1000-\u1021][\u102b-\u103e]*)(\u1004\u103a\u1039)(?![\u1000-\u1021])/gu,
    "$2$1");
  result = result.replace(/([\u1000-\u1021\u101d\u1047\u1048])\u1031([\u103b\u103c]?)([\u102f\u102e]+)/gu,
    "$1$2$3\u1031");
  result = result.replace(/([\u1000-\u1021\u101d\u1047\u1048])(\u1031)([\u103b\u103c])/gu,
    "$1$3$2");
  result = result.replace(/([\u1000-\u1021])([\u1000-\u1021])(\u1004\u103a\u1039)/gu,
    "$1$3$2");
  result = result.replaceAll("ဦး", "ဦး");
  result = fixDigitConsonantConfusion(result);
  result = result.replace(/([\u1000-\u1021][\u103b\u103c][\u103b\u103c\u102f\u102e]*\u1031?)\u1044/gu,
    "$1\u102c");
  return result;
}
