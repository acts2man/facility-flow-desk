#!/usr/bin/env node
/**
 * STAGE 1 of moving Cheema packets and SS Card scans into the locked bucket. COPY ONLY.
 *
 * This script NEVER deletes anything and NEVER overwrites anything. It does not touch resident_document.file_url, so every
 * file keeps opening exactly as it does today. Run it from YOUR OWN computer (the CRM's cloud workspace cannot reach storage).
 * Plain-language steps: docs/runbooks/sensitive-doc-move-stage1.md
 *
 *   node scripts/ops/stage1-copy-sensitive-docs.mjs             DRY RUN (default). Reads only. Lists the rows: id, type, size.
 *   node scripts/ops/stage1-copy-sensitive-docs.mjs --run       The real copy (after a dry run looks right).
 *   node scripts/ops/stage1-copy-sensitive-docs.mjs --run --via-download
 *        Same, but the bytes travel through this computer instead of being copied inside Supabase. Only use it if a plain
 *        --run says the copy call itself is not supported. Slower; still never overwrites.
 *
 * KEY. Reads the service-role key from the environment variable SUPABASE_SERVICE_ROLE_KEY. The key is never printed,
 * logged, written to a file, or placed in a URL. Error text is scrubbed of the key and of every file name before it is shown.
 *
 * WHAT THE REAL RUN DOES, for each cheema_packet / social_security_card row whose file is in THIS project's resident-documents
 * bucket (a row pointing at the retired project is skipped and never touched):
 *   a) saves the row's current file_url in resident_document_file_url_backup (insert only; an existing row is never changed)
 *   b) copies the object into resident-sensitive-documents as <resident_id>/<uuid>.<ext>      (the working copy)
 *   c) copies it again to resident-sensitive-documents as backup/<resident_id>/<original name> (the permanent backup)
 *   d) downloads the original and BOTH copies and compares size AND sha256
 *   e) only if both match: adds the resident_document_secure_file row that points at the working copy
 * The working copy's <uuid> is derived from the row id, so a second run finds the same path (no second copy is ever made).
 *
 * IF A TARGET ALREADY EXISTS it is never overwritten. A target that is byte-for-byte identical to the original (same size and
 * sha256, e.g. left by an earlier run that was interrupted) is accepted as already done; any other existing target STOPS the
 * run. The run also stops at the first row that fails any step, and prints which row. Nothing already done is undone.
 *
 * OUTPUT is row ids, document types, sizes and sha256 only. File names and contents are never printed.
 */
import { createHash } from "node:crypto";

const PROJECT_REF = "ntkmjjfjlipdqxkykrtw";
const SOURCE_BUCKET = "resident-documents";
const LOCKED_BUCKET = "resident-sensitive-documents";
const TYPES = ["cheema_packet", "social_security_card"];
const EXT_BY_MIME = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
const EXT_BY_NAME = { pdf: "pdf", jpg: "jpg", jpeg: "jpg", png: "png" };

// ── arguments ───────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const KNOWN = new Set(["--run", "--via-download", "--help"]);
const unknown = argv.filter((a) => !KNOWN.has(a));
if (unknown.length || argv.includes("--help")) {
  console.log("Usage: node scripts/ops/stage1-copy-sensitive-docs.mjs [--run] [--via-download]\n(no flags = dry run, reads only)");
  process.exit(unknown.length ? 2 : 0);
}
const RUN = argv.includes("--run");
const VIA_DOWNLOAD = argv.includes("--via-download");
if (VIA_DOWNLOAD && !RUN) {
  console.log("--via-download only means something together with --run.");
  process.exit(2);
}

// ── where to talk to ────────────────────────────────────────────────────────
// The address is fixed to this project. The only exception is the automated test, which must say so twice AND point at this
// computer; this stops an environment variable from ever sending the key to another host.
let BASE = `https://${PROJECT_REF}.supabase.co`;
if (process.env.STAGE1_TEST_MODE === "I_AM_A_TEST" && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(process.env.STAGE1_TEST_BASE_URL || "")) {
  BASE = process.env.STAGE1_TEST_BASE_URL;
}

if (Number(process.versions.node.split(".")[0]) < 18) {
  console.log("This needs Node 18 or newer. Install the current LTS version from https://nodejs.org and try again.");
  process.exit(2);
}
const KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
if (!KEY) {
  console.log("SUPABASE_SERVICE_ROLE_KEY is not set in this terminal. See docs/runbooks/sensitive-doc-move-stage1.md, step 3.");
  process.exit(2);
}

// ── nothing sensitive in any message ────────────────────────────────────────
const scrub = new Set([KEY]);
const remember = (...vals) => vals.forEach((v) => v && String(v).length >= 4 && scrub.add(String(v)));
function redact(text) {
  let out = String(text ?? "");
  for (const s of scrub) {
    for (const form of new Set([s, encodeURIComponent(s), encodeURI(s)])) out = out.split(form).join("[hidden]");
  }
  return out;
}
class StepError extends Error {}
const fail = (step, msg) => new StepError(`${step}: ${redact(msg)}`);

// ── HTTP ────────────────────────────────────────────────────────────────────
const authHeaders = () => {
  const h = { apikey: KEY };
  if (KEY.startsWith("eyJ")) h.Authorization = `Bearer ${KEY}`; // legacy JWT key; the newer sb_secret_ keys go in apikey only
  return h;
};
const enc = (p) => p.split("/").map(encodeURIComponent).join("/");

async function call(step, method, path, { json, body, headers = {}, timeoutMs = 120000 } = {}) {
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { ...authHeaders(), ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: json !== undefined ? JSON.stringify(json) : body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw fail(step, `could not reach Supabase (${e?.cause?.code || e?.name || "network error"})`);
  }
  return res;
}
async function errorOf(step, res) {
  let detail = "";
  try {
    const j = await res.json();
    detail = j?.message || j?.error || j?.hint || "";
  } catch { /* no body */ }
  return fail(step, `HTTP ${res.status}${detail ? ` - ${String(detail).slice(0, 160)}` : ""}`);
}
async function getJson(step, path) {
  const res = await call(step, "GET", path);
  if (!res.ok) throw await errorOf(step, res);
  return res.json();
}

// ── storage helpers ─────────────────────────────────────────────────────────
// Looks one object up (size + type) without downloading it. null = not there.
async function statObject(bucket, objectPath) {
  const slash = objectPath.lastIndexOf("/");
  const folder = slash >= 0 ? objectPath.slice(0, slash) : "";
  const name = objectPath.slice(slash + 1);
  for (let offset = 0; ; offset += 1000) {
    const res = await call("look up file", "POST", `/storage/v1/object/list/${bucket}`, {
      json: { prefix: folder, limit: 1000, offset, search: name, sortBy: { column: "name", order: "asc" } },
    });
    if (!res.ok) throw await errorOf("look up file", res);
    const items = await res.json();
    const hit = items.find((i) => i.name === name && i.id !== null);
    if (hit) return { size: Number(hit.metadata?.size ?? NaN), mime: hit.metadata?.mimetype ?? null };
    if (items.length < 1000) return null;
  }
}
// Downloads one object only to measure it: size + sha256. Contents are not kept (unless keepBytes) and never printed.
async function measure(step, bucket, objectPath, keepBytes = false) {
  const res = await call(step, "GET", `/storage/v1/object/authenticated/${bucket}/${enc(objectPath)}`, { timeoutMs: 600000 });
  if (!res.ok) throw await errorOf(step, res);
  const hash = createHash("sha256");
  let size = 0;
  const chunks = [];
  for await (const chunk of res.body) {
    hash.update(chunk);
    size += chunk.length;
    if (keepBytes) chunks.push(chunk);
  }
  return { size, sha256: hash.digest("hex"), bytes: keepBytes ? Buffer.concat(chunks) : null };
}
// Writes a NEW object. Never overwrites (no upsert is ever requested; the caller has also just checked it is absent).
async function createCopy(step, srcPath, dstPath, mime, srcBytes) {
  if (!VIA_DOWNLOAD) {
    const res = await call(step, "POST", "/storage/v1/object/copy", {
      json: { bucketId: SOURCE_BUCKET, sourceKey: srcPath, destinationBucket: LOCKED_BUCKET, destinationKey: dstPath },
      timeoutMs: 600000,
    });
    if (!res.ok) throw await errorOf(step, res);
    return;
  }
  const res = await call(step, "POST", `/storage/v1/object/${LOCKED_BUCKET}/${enc(dstPath)}`, {
    body: srcBytes,
    headers: { "Content-Type": mime || "application/octet-stream", "x-upsert": "false", "Cache-Control": "max-age=3600" },
    timeoutMs: 600000,
  });
  if (!res.ok) throw await errorOf(step, res);
}

// ── plan ────────────────────────────────────────────────────────────────────
const ownHost = new URL(BASE).host;
function parseOwnObject(fileUrl) {
  let u;
  try { u = new URL(String(fileUrl)); } catch { return { kind: "unreadable" }; }
  if (u.host !== ownHost) return { kind: "other_project" };
  const m = /^\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/.exec(u.pathname);
  if (!m) return { kind: "unreadable" };
  let path;
  try { path = decodeURIComponent(m[2]); } catch { return { kind: "unreadable" }; }
  if (m[1] !== SOURCE_BUCKET || !path || path.endsWith("/") || path.split("/").some((s) => s === ".." || s === "")) return { kind: "unreadable" };
  return { kind: "own", path };
}
function workingPath(residentId, docId, ext) {
  const h = createHash("sha256").update(`stage1-working-copy:${docId}`).digest("hex");
  const uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  return `${residentId}/${uuid}.${ext}`;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadRows() {
  const rows = await getJson(
    "read rows", `/rest/v1/resident_document?select=id,resident_id,document_type,file_url&document_type=in.(${TYPES.join(",")})&order=id`);
  return rows;
}

// ── main ────────────────────────────────────────────────────────────────────
const line = (...parts) => console.log(parts.join(" | "));

async function main() {
  console.log(RUN ? "REAL RUN (copy only: nothing is deleted or overwritten)" : "DRY RUN (reads only: nothing is written)");
  console.log(`Project: ${PROJECT_REF}${BASE.includes("127.0.0.1") || BASE.includes("localhost") ? "  [TEST SERVER]" : ""}\n`);

  // Preflight: the locked bucket must be ready and the backup table must exist.
  const bucket = await getJson("check locked bucket", `/storage/v1/bucket/${LOCKED_BUCKET}`);
  const cap = bucket.file_size_limit ?? Infinity;
  const mimes = bucket.allowed_mime_types || null;
  console.log(`Locked bucket: private=${bucket.public === false ? "yes" : "NO"}  size cap=${cap === Infinity ? "none" : cap} bytes`);
  if (bucket.public !== false) throw fail("preflight", "the locked bucket is not private. Stop and tell Claude.");
  if (mimes && !(mimes.includes("application/pdf") && mimes.includes("image/jpeg"))) throw fail("preflight", "the locked bucket does not allow PDF and JPEG files.");

  const backupProbe = await call("check backup table", "GET", "/rest/v1/resident_document_file_url_backup?select=document_id&limit=1");
  if (!backupProbe.ok) {
    throw fail("preflight", backupProbe.status === 404
      ? "the backup table does not exist yet. The prerequisite pull request has not been merged. Do not continue."
      : `cannot read the backup table (HTTP ${backupProbe.status}).`);
  }

  const rows = await loadRows();
  const ids = rows.map((r) => r.id);
  const inList = `(${ids.join(",")})`;
  const secureRows = ids.length ? await getJson("read secure rows", `/rest/v1/resident_document_secure_file?select=document_id,storage_path&document_id=in.${inList}`) : [];
  const backupRows = ids.length ? await getJson("read backup rows", `/rest/v1/resident_document_file_url_backup?select=document_id,old_file_url&document_id=in.${inList}`) : [];
  const secureBy = new Map(secureRows.map((s) => [s.document_id, s]));
  const backupBy = new Map(backupRows.map((b) => [b.document_id, b]));
  console.log(`Rows of these two types: ${rows.length}\n`);

  // Work out each row.
  const plan = [];
  for (const r of rows) {
    const p = { row: r, skip: null, src: null, size: null, mime: null, ext: null };
    if (!UUID_RE.test(r.id) || !UUID_RE.test(String(r.resident_id || ""))) p.skip = "row has no valid resident id (stop)";
    else if (!r.file_url) p.skip = "no file_url on the row (nothing to copy)";
    else {
      const o = parseOwnObject(r.file_url);
      if (o.kind === "other_project") p.skip = "file is in another (retired) project - skipped, not touched";
      else if (o.kind === "unreadable") p.skip = "file link not understood (stop)";
      else {
        p.src = o.path;
        remember(o.path, o.path.slice(o.path.lastIndexOf("/") + 1));
      }
    }
    plan.push(p);
  }

  let stopNow = false;
  for (const p of plan) {
    if (!p.src) continue;
    const st = await statObject(SOURCE_BUCKET, p.src);
    if (!st) { p.skip = "original file NOT FOUND in storage (stop)"; continue; }
    p.size = st.size;
    p.mime = st.mime;
    const nameExt = p.src.includes(".") ? p.src.split(".").pop().toLowerCase() : "";
    p.ext = EXT_BY_MIME[st.mime] || EXT_BY_NAME[nameExt] || null;
    if (!p.ext) p.skip = "file type is not PDF/JPEG/PNG (stop)";
    else if (Number.isFinite(p.size) && p.size > cap) p.skip = `larger than the locked bucket cap (${p.size} > ${cap}) - the prerequisite change is not live (stop)`;
  }

  if (!RUN) {
    console.log("row id | type | size (bytes) | what a real run would do");
    let total = 0;
    for (const p of plan) {
      if (!p.src || p.skip) { line(p.row.id, p.row.document_type, p.size ?? "-", p.skip); if (/\(stop\)/.test(p.skip || "")) stopNow = true; continue; }
      total += p.size || 0;
      const w = workingPath(p.row.resident_id, p.row.id, p.ext);
      const b = `backup/${p.row.resident_id}/${p.src.slice(p.src.lastIndexOf("/") + 1)}`;
      remember(w, b);
      const [wEx, bEx] = [await statObject(LOCKED_BUCKET, w), await statObject(LOCKED_BUCKET, b)];
      const notes = [
        backupBy.has(p.row.id) ? "backup row exists" : "save old link",
        secureBy.has(p.row.id) ? "secure row exists" : "add secure row",
        wEx ? "working copy ALREADY there (will be verified, never overwritten)" : "make working copy",
        bEx ? "backup copy ALREADY there (will be verified, never overwritten)" : "make backup copy",
      ];
      line(p.row.id, p.row.document_type, p.size, notes.join(", "));
    }
    console.log(`\nTotal to copy: ${total} bytes (twice: working copy + backup).`);
    console.log(stopNow ? "\nSOMETHING NEEDS ATTENTION above (marked 'stop'). Do not run --run until it is explained." : "\nDry run finished. Nothing was written.");
    return stopNow ? 1 : 0;
  }

  // ── real run ──
  const bad = plan.find((p) => p.skip && /\(stop\)/.test(p.skip));
  if (bad) { line(bad.row.id, bad.row.document_type, `NOT STARTED: ${bad.skip}`); return 1; }

  const results = [];
  for (const p of plan) {
    const { row } = p;
    if (p.skip) { line(row.id, row.document_type, `skipped: ${p.skip}`); results.push({ row, skipped: true }); continue; }
    const base = p.src.slice(p.src.lastIndexOf("/") + 1);
    const wPath = workingPath(row.resident_id, row.id, p.ext);
    const bPath = `backup/${row.resident_id}/${base}`;
    remember(wPath, bPath);
    let step = "start";
    try {
      step = "read original";
      const orig = await measure(step, SOURCE_BUCKET, p.src, VIA_DOWNLOAD);
      if (Number.isFinite(p.size) && orig.size !== p.size) throw fail(step, "the downloaded size differs from the size storage reports");

      // a) the old link. Insert only; an existing row must say the same thing.
      step = "save old link";
      const have = backupBy.get(row.id);
      if (!have) {
        const res = await call(step, "POST", "/rest/v1/resident_document_file_url_backup", {
          json: { document_id: row.id, old_file_url: row.file_url }, headers: { Prefer: "return=minimal" },
        });
        if (!res.ok && res.status !== 409) throw await errorOf(step, res);
      }
      const back = await getJson(step, `/rest/v1/resident_document_file_url_backup?select=old_file_url&document_id=eq.${row.id}`);
      if (back.length !== 1 || back[0].old_file_url !== row.file_url) throw fail(step, "the saved old link does not match the row's current link (not changed)");

      // b) + c) the two copies. A target that exists is verified, never overwritten.
      const made = {};
      for (const [label, target] of [["working", wPath], ["backup", bPath]]) {
        step = `${label} copy`;
        const existing = await statObject(LOCKED_BUCKET, target);
        if (!existing) await createCopy(step, p.src, target, p.mime, orig.bytes);
        made[label] = { ...(await measure(`verify ${label} copy`, LOCKED_BUCKET, target)), existed: !!existing };
        if (made[label].size !== orig.size || made[label].sha256 !== orig.sha256) {
          throw fail(`verify ${label} copy`, existing
            ? `a file already exists at the ${label} target and it is NOT identical to the original. It was not touched.`
            : `the ${label} copy does not match the original (size or sha256).`);
        }
      }

      // e) the secure_file row, only now that both copies are proven identical.
      step = "add secure row";
      const sec = secureBy.get(row.id);
      if (sec) {
        if (sec.storage_path !== wPath) throw fail(step, "the row already has a secure file row pointing somewhere else. Not changed.");
      } else {
        const res = await call(step, "POST", "/rest/v1/resident_document_secure_file", {
          json: { document_id: row.id, storage_path: wPath, original_file_name: base, content_type: p.mime, size_bytes: orig.size },
          headers: { Prefer: "return=minimal" },
        });
        if (!res.ok && res.status !== 409) throw await errorOf(step, res);
      }

      line(row.id, row.document_type, `original sha256 ${orig.sha256} (${orig.size} bytes)`,
        `working copy match: yes sha256 ${made.working.sha256}${made.working.existed ? " (already there)" : ""}`,
        `backup copy match: yes sha256 ${made.backup.sha256}${made.backup.existed ? " (already there)" : ""}`);
      results.push({ row, ok: true });
    } catch (e) {
      // A StepError already starts with the step that failed; anything unexpected gets the step we were on.
      line(row.id, row.document_type, `FAILED at ${e instanceof StepError ? e.message : `${step}: ${redact(e?.message || e)}`}`);
      console.log("\nSTOPPED at this row. Nothing was deleted or overwritten. Rows above this one are finished and stay valid. Send this output back and wait.");
      return 1;
    }
  }
  const done = results.filter((r) => r.ok).length;
  console.log(`\nFinished: ${done} row(s) copied and verified, ${results.length - done} skipped. Nothing was deleted, overwritten, or changed on the documents themselves.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.log(`\nSTOPPED: ${e instanceof StepError ? e.message : redact(e?.message || e)}\nNothing was written.`);
    process.exit(1);
  },
);
