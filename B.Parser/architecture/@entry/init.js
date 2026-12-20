/*
(new/init) The door of the input stage, up to decryption - one function.
It imports only the lane functions (pdf/docx/ocr) at top level; all
wiring lives inside them. InitInput intercepts the call by caller:
  site    -> limit, then file reader (site calls carry a file on disk)
  owner   -> limit, then file reader for a path, direct object either way
  service -> limit, no file reader (service calls carry the object)
Either side is packed into [metadata, object] (metadata.js); the
metadata names the file, and the matching lane function takes both.
The scoped cleanup helpers below release only scratch owned by this stage.
*/
import fs from "node:fs";
import { MAX_INPUT_BYTES, MAX_INPUT_MB } from "./helper/limit.js";
import { generatorA } from "./helper/file-reader.js";
import { packInput } from "./helper/metadata.js";
import { preparePdf } from "../@init/pdf/pdf.js";
import { prepareDocx } from "../@init/docx/read.js";
import { prepareOcr } from "../@core/ocr/read.js";

// A prepared input owns only the scratch files created by the input stage.
// Keeping the ownership in a WeakMap avoids changing the public prepared
// object shape while giving the conversion door a deterministic cleanup hook.
const preparedScratch = new WeakMap();

async function removeScratch(paths) {
  let firstError = null;
  for (const target of paths) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== "ENOENT" && !firstError) firstError = error;
    }
  }
  if (firstError) throw firstError;
}

// Direct stage callers own the prepared value and must release it when they
// are done. The high-level convert/CLI/host paths use withPreparedInput below.
export async function releasePreparedInput(prepared) {
  const paths = preparedScratch.get(prepared);
  if (!paths) return;
  await removeScratch(paths);
  preparedScratch.delete(prepared);
}

async function* byteChunks(object) {
  if (object instanceof Uint8Array) {
    yield Buffer.from(object.buffer, object.byteOffset, object.byteLength);
    return;
  }
  if (object && typeof object[Symbol.asyncIterator] === "function") {
    for await (const chunk of object) yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    return;
  }
  throw new TypeError("InitInput: object must be bytes or a readable byte stream");
}

export async function InitInput(trigger = {}, caller = "owner") {
  const who = String(caller ?? "owner").toLowerCase();
  if (!["site", "owner", "service"].includes(who)) {
    throw new TypeError("InitInput: caller must be site, owner or service");
  }
  const { path: filePath = null, object = null, filename = null, job = null } = trigger ?? {};
  if ((filePath === null) === (object === null)) {
    throw new TypeError("InitInput: give exactly one of { path } or { object }");
  }

  // limit first - before any reading happens on either side
  if (filePath !== null) {
    if (who === "service") throw new TypeError("InitInput: service calls carry the object, not a file path");
    const { size } = fs.statSync(filePath);
    if (size > MAX_INPUT_BYTES) throw new Error("Parser input exceeds the " + MAX_INPUT_MB + " MB cap");
  } else {
    if (who === "site") throw new TypeError("InitInput: site calls carry a file on disk, not an object");
    if (object instanceof Uint8Array && object.byteLength > MAX_INPUT_BYTES) {
      throw new Error("Parser input exceeds the " + MAX_INPUT_MB + " MB cap");
    }
  }

  const scratch = new Set();
  const onScratch = (file) => {
    if (typeof file === "string" && file) scratch.add(file);
  };

  try {
    // file reader for the disk side; no file reader for service objects
    const { metadata, object: packed } = filePath !== null
      ? await packInput(generatorA(filePath), { filename: filename ?? filePath, origin: "disk", caller: who, job })
      : await packInput(byteChunks(object), { filename, origin: "external", caller: who, job });

    let prepared;
    if (metadata.kind === "pdf") prepared = await preparePdf(metadata, packed, { onScratch });
    else if (metadata.kind === "docx") prepared = await prepareDocx(metadata, packed, { onScratch });
    else if (metadata.kind === "ocr") prepared = await prepareOcr(metadata, packed, { onScratch });
    else prepared = { kind: "other", metadata, object: packed };

    if (prepared && typeof prepared === "object") preparedScratch.set(prepared, scratch);
    return prepared;
  } catch (error) {
    // Preparation can fail after collecting a file or after qpdf/split has
    // created additional files. Remove those files without masking the
    // original validation/decryption error.
    await removeScratch(scratch).catch(() => {});
    throw error;
  }
}

// Context-manager equivalent for JavaScript callers that compose the public
// stages. The callback may return a parsed result; the prepared path is valid
// only for the duration of the callback.
export async function withPreparedInput(trigger, caller, callback) {
  if (typeof callback !== "function") throw new TypeError("withPreparedInput: callback is required");
  const prepared = await InitInput(trigger, caller);
  try {
    return await callback(prepared);
  } finally {
    await releasePreparedInput(prepared);
  }
}
