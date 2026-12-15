// @vitest-environment node
// Stage 1 copy script (scripts/ops/stage1-copy-sensitive-docs.mjs), run for real against a local stand-in for Supabase.
// What this proves: the dry run writes nothing; the real run copies twice, verifies by size AND sha256, never overwrites,
// never deletes, is safe to run twice, stops on any failure, skips the retired-project row, and never prints the key or a
// file name. What it cannot prove: how the REAL Supabase answers (that is what the dry run on Troy's computer shows).
import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SCRIPT = path.resolve(process.cwd(), "scripts/ops/stage1-copy-sensitive-docs.mjs");
const KEY = "eyJFAKE.KEY-for-the-test.never-print-me";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const R1 = "11111111-1111-4111-8111-111111111111";
const R2 = "22222222-2222-4222-8222-222222222222";
const D1 = "aaaaaaa1-0000-4000-8000-000000000001";
const D2 = "aaaaaaa2-0000-4000-8000-000000000002";
const D3 = "aaaaaaa3-0000-4000-8000-000000000003";
const NAME1 = "1731000000000-Secret_Resident_Name_Cheema.pdf";
const NAME2 = "1731000000001-ssn_front.jpg";
const BYTES1 = Buffer.from("cheema-packet-bytes-".repeat(500));
const BYTES2 = Buffer.from("ssn-card-image-bytes-".repeat(50));

const servers = [];
afterEach(async () => { while (servers.length) await new Promise((r) => servers.pop().close(r)); });

async function mock(opts = {}) {
  const calls = [];
  const store = { "resident-documents": new Map(), "resident-sensitive-documents": new Map() };
  const tables = { backup: [], secure: [], docs: [] };
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, "http://x");
    calls.push({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, bodyLen: body.length });
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    const p = url.pathname;
    let m;
    if (req.method === "GET" && p === "/storage/v1/bucket/resident-sensitive-documents") {
      return send(200, { public: false, file_size_limit: opts.cap ?? 26214400, allowed_mime_types: ["application/pdf", "image/png", "image/jpeg"] });
    }
    if (req.method === "POST" && (m = /^\/storage\/v1\/object\/list\/([^/]+)$/.exec(p))) {
      const { prefix, search } = JSON.parse(body.toString());
      const items = [...store[m[1]].entries()]
        .filter(([k]) => k.slice(0, k.lastIndexOf("/")) === prefix && k.slice(k.lastIndexOf("/") + 1).includes(search || ""))
        .map(([k, v]) => ({ name: k.slice(k.lastIndexOf("/") + 1), id: "obj", metadata: { size: v.bytes.length, mimetype: v.mime } }));
      return send(200, items);
    }
    if (req.method === "GET" && (m = /^\/storage\/v1\/object\/authenticated\/([^/]+)\/(.+)$/.exec(p))) {
      const o = store[m[1]].get(decodeURIComponent(m[2]));
      if (!o) return send(404, { message: `Object not found ${decodeURIComponent(m[2])}` });
      res.writeHead(200); return res.end(o.bytes);
    }
    if (req.method === "POST" && p === "/storage/v1/object/copy") {
      const j = JSON.parse(body.toString());
      const src = store[j.bucketId].get(j.sourceKey);
      const dst = store[j.destinationBucket];
      if (!src) return send(404, { message: `source missing ${j.sourceKey}` });
      if (dst.has(j.destinationKey)) return send(409, { message: `The resource already exists ${j.destinationKey}` });
      dst.set(j.destinationKey, { bytes: opts.corruptCopy ? Buffer.from("corrupted") : src.bytes, mime: src.mime });
      return send(200, { Key: j.destinationKey });
    }
    if (req.method === "POST" && (m = /^\/storage\/v1\/object\/(resident-sensitive-documents)\/(.+)$/.exec(p))) {
      const key = decodeURIComponent(m[2]);
      if (store[m[1]].has(key) || req.headers["x-upsert"] !== "false") return send(409, { message: "exists" });
      store[m[1]].set(key, { bytes: body, mime: req.headers["content-type"] });
      return send(200, { Key: key });
    }
    if (p === "/rest/v1/resident_document_file_url_backup") {
      if (opts.noBackupTable) return send(404, { code: "PGRST205", message: "table not found" });
      if (req.method === "POST") {
        const row = JSON.parse(body.toString());
        if (tables.backup.some((b) => b.document_id === row.document_id)) return send(409, { message: "duplicate" });
        tables.backup.push(row); res.writeHead(201); return res.end();
      }
      const eq = /document_id=eq\.([^&]+)/.exec(url.search);
      return send(200, eq ? tables.backup.filter((b) => b.document_id === eq[1]) : tables.backup);
    }
    if (p === "/rest/v1/resident_document_secure_file") {
      if (req.method === "POST") {
        const row = JSON.parse(body.toString());
        if (tables.secure.some((b) => b.document_id === row.document_id)) return send(409, { message: "duplicate" });
        tables.secure.push(row); res.writeHead(201); return res.end();
      }
      return send(200, tables.secure);
    }
    if (req.method === "GET" && p === "/rest/v1/resident_document") return send(200, tables.docs);
    return send(500, { message: `unexpected ${req.method} ${p}` });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  servers.push(srv);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const own = (name, resident) => `${base}/storage/v1/object/public/resident-documents/${resident}/${encodeURIComponent(name)}`;
  store["resident-documents"].set(`${R1}/${NAME1}`, { bytes: BYTES1, mime: "application/pdf" });
  store["resident-documents"].set(`${R2}/${NAME2}`, { bytes: BYTES2, mime: "image/jpeg" });
  tables.docs.push(
    { id: D1, resident_id: R1, document_type: "cheema_packet", file_url: own(NAME1, R1) },
    { id: D2, resident_id: R2, document_type: "social_security_card", file_url: own(NAME2, R2) },
    { id: D3, resident_id: R1, document_type: "cheema_packet", file_url: "https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public/resident-documents/x/old.pdf" },
  );
  return { base, calls, store, tables };
}

function runScript(base, args = [], env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { PATH: process.env.PATH, STAGE1_TEST_MODE: "I_AM_A_TEST", STAGE1_TEST_BASE_URL: base, SUPABASE_SERVICE_ROLE_KEY: KEY, ...env },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
}
const writes = (calls) => calls.filter((c) => c.method !== "GET" && !(c.method === "POST" && /\/object\/list\//.test(c.path)));
const noSecrets = (out) => {
  expect(out).not.toContain(KEY);
  for (const s of [NAME1, NAME2, "Secret_Resident_Name", encodeURIComponent(NAME1), "ssn_front"]) expect(out).not.toContain(s);
};

describe("dry run (the default)", () => {
  it("lists id, type and size, writes nothing, hides names, skips the retired-project row", async () => {
    const s = await mock();
    const { code, out } = await runScript(s.base);
    expect(code).toBe(0);
    expect(out).toContain("DRY RUN");
    expect(out).toContain(`${D1} | cheema_packet | ${BYTES1.length}`);
    expect(out).toContain(`${D2} | social_security_card | ${BYTES2.length}`);
    expect(out).toMatch(new RegExp(`${D3} \\| cheema_packet \\| - \\| file is in another \\(retired\\) project`));
    expect(writes(s.calls)).toEqual([]);
    expect(s.calls.some((c) => /\/object\/authenticated\//.test(c.path))).toBe(false); // not even a download
    noSecrets(out);
  });
  it("makes no write even when something is wrong (cap too low)", async () => {
    const s = await mock({ cap: 1000 });
    const { code, out } = await runScript(s.base);
    expect(code).toBe(1);
    expect(out).toMatch(/larger than the locked bucket cap/);
    expect(writes(s.calls)).toEqual([]);
  });
});

describe("real run", () => {
  it("saves the old link, makes both copies, verifies size + sha256, adds secure rows, deletes and overwrites nothing", async () => {
    const s = await mock();
    const { code, out } = await runScript(s.base, ["--run"]);
    expect(code).toBe(0);
    expect(out).toContain(`${D1} | cheema_packet`);
    expect(out).toContain(`working copy match: yes sha256 ${sha(BYTES1)}`);
    expect(out).toContain(`backup copy match: yes sha256 ${sha(BYTES1)}`);
    expect(out).toContain(`original sha256 ${sha(BYTES2)}`);
    expect(out).toMatch(new RegExp(`${D3} \\| cheema_packet \\| skipped`));
    const locked = [...s.store["resident-sensitive-documents"].entries()];
    expect(locked.length).toBe(4); // 2 working + 2 backup
    expect(locked.filter(([k]) => k.startsWith("backup/")).length).toBe(2);
    expect(locked.find(([k]) => k === `backup/${R1}/${NAME1}`)[1].bytes.equals(BYTES1)).toBe(true);
    const work = locked.filter(([k]) => !k.startsWith("backup/"));
    for (const [k] of work) expect(k).toMatch(new RegExp(`^(${R1}|${R2})/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}\\.(pdf|jpg)$`));
    expect(s.tables.backup.map((b) => b.document_id).sort()).toEqual([D1, D2]);
    expect(s.tables.backup.find((b) => b.document_id === D1).old_file_url).toBe(s.tables.docs[0].file_url);
    expect(s.tables.secure.map((r) => r.document_id).sort()).toEqual([D1, D2]);
    expect(s.tables.secure.find((r) => r.document_id === D1).storage_path).toBe(work.find(([k]) => k.startsWith(R1))[0]);
    // originals untouched, the documents' own rows untouched, no delete / patch / put / upsert of any kind
    expect(s.store["resident-documents"].size).toBe(2);
    expect(s.tables.docs[0].file_url).toContain("resident-documents");
    expect(s.calls.filter((c) => ["DELETE", "PATCH", "PUT"].includes(c.method))).toEqual([]);
    expect(s.calls.some((c) => c.headers["x-upsert"] === "true")).toBe(false);
    expect(s.calls.every((c) => !c.query.includes("eyJ") && !c.path.includes("eyJ"))).toBe(true); // key never in a URL
    noSecrets(out);
  });

  it("running it twice changes nothing (no duplicates, no overwrites)", async () => {
    const s = await mock();
    await runScript(s.base, ["--run"]);
    const before = JSON.stringify([...s.store["resident-sensitive-documents"].keys()].sort());
    const [nb, ns] = [s.tables.backup.length, s.tables.secure.length];
    s.calls.length = 0;
    const { code, out } = await runScript(s.base, ["--run"]);
    expect(code).toBe(0);
    expect(out).toContain("(already there)");
    expect(JSON.stringify([...s.store["resident-sensitive-documents"].keys()].sort())).toBe(before);
    expect([s.tables.backup.length, s.tables.secure.length]).toEqual([nb, ns]);
    expect(writes(s.calls)).toEqual([]);
  });

  it("recovers after an interrupted run (working copy there, no secure row yet) without a second copy", async () => {
    const s = await mock();
    await runScript(s.base, ["--run"]);
    s.tables.secure.length = 0; // pretend the run died before the secure rows
    const keys = [...s.store["resident-sensitive-documents"].keys()].sort();
    const { code } = await runScript(s.base, ["--run"]);
    expect(code).toBe(0);
    expect([...s.store["resident-sensitive-documents"].keys()].sort()).toEqual(keys);
    expect(s.tables.secure.length).toBe(2);
  });

  it("STOPS, touching nothing, when a different file already sits at a target", async () => {
    const s = await mock();
    await runScript(s.base, ["--run"]);
    s.tables.secure.length = 0;
    const bk = `backup/${R1}/${NAME1}`;
    s.store["resident-sensitive-documents"].set(bk, { bytes: Buffer.from("someone else's file"), mime: "application/pdf" });
    const { code, out } = await runScript(s.base, ["--run"]);
    expect(code).toBe(1);
    expect(out).toMatch(/FAILED at verify backup copy: .*NOT identical/);
    expect(out).toContain(D1);
    expect(s.store["resident-sensitive-documents"].get(bk).bytes.toString()).toBe("someone else's file");
    expect(s.tables.secure.length).toBe(0);
    noSecrets(out);
  });

  it("STOPS at the first row whose copy does not match, adds no secure row for it, and names the row", async () => {
    const s = await mock({ corruptCopy: true });
    const { code, out } = await runScript(s.base, ["--run"]);
    expect(code).toBe(1);
    expect(out).toMatch(new RegExp(`${D1} \\| cheema_packet \\| FAILED at verify working copy`));
    expect(s.tables.secure).toEqual([]);
    expect(out).not.toContain(D2); // stopped before the next row
  });

  it("refuses to start when the prerequisite is missing (no backup table / cap too low), writing nothing", async () => {
    for (const opts of [{ noBackupTable: true }, { cap: 1000 }]) {
      const s = await mock(opts);
      const { code } = await runScript(s.base, ["--run"]);
      expect(code).toBe(1);
      expect(writes(s.calls)).toEqual([]);
    }
  });

  it("--via-download works too, and still never overwrites", async () => {
    const s = await mock();
    const { code, out } = await runScript(s.base, ["--run", "--via-download"]);
    expect(code).toBe(0);
    expect(out).toContain(`working copy match: yes sha256 ${sha(BYTES1)}`);
    expect(s.calls.some((c) => c.path === "/storage/v1/object/copy")).toBe(false);
    expect(s.calls.filter((c) => c.method === "POST" && /object\/resident-sensitive/.test(c.path)).every((c) => c.headers["x-upsert"] === "false")).toBe(true);
  });

  it("scrubs the key and file names out of error text from the server", async () => {
    const s = await mock();
    s.store["resident-documents"].delete(`${R1}/${NAME1}`); // original vanishes after the plan is made? it is found missing at planning
    const { code, out } = await runScript(s.base, ["--run"]);
    expect(code).toBe(1);
    expect(out).toMatch(/NOT FOUND in storage/);
    noSecrets(out);
  });
});

describe("safety rails", () => {
  it("does nothing without the key", async () => {
    const s = await mock();
    const { code, out } = await runScript(s.base, [], { SUPABASE_SERVICE_ROLE_KEY: "" });
    expect(code).toBe(2);
    expect(out).toContain("SUPABASE_SERVICE_ROLE_KEY is not set");
    expect(s.calls).toEqual([]);
  });
  it("ignores a test address that is not this computer (the key can never be sent to another host)", async () => {
    const r = await runScript("https://evil.example.com", [], { STAGE1_TEST_BASE_URL: "https://evil.example.com" });
    expect(r.out).not.toContain("evil.example.com");
    expect(r.out).toContain("ntkmjjfjlipdqxkykrtw");
  });
  it("source: no delete / remove / upsert / key-printing call exists in the script", () => {
    const src = fs.readFileSync(SCRIPT, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/method:\s*["']DELETE["']|["']DELETE["']|["']PATCH["']|["']PUT["']/);
    expect(src).not.toMatch(/\.remove\(|x-upsert["']?:\s*["']true/i);
    expect(src).not.toMatch(/console\.\w+\([^)]*\bKEY\b/);
    expect(src).not.toMatch(/writeFile|appendFile|createWriteStream/);
  });
});
