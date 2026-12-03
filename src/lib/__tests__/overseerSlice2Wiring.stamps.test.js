// Slice 2 stamps test (SLICE2 contract v1.3 section 1, "STAMPS TEST (S10, automated)"). It checks ONLY:
//   (i)   every Slice 2 migration file's name stamp equals its stamps.env entry;
//   (ii)  the stamps are strictly increasing in apply order;
//   (iii) no Slice 2 migration, seed or rollback file text contains a 14-digit stamp.
// It does NOT enforce the 20261203155000 -> 20261204000000 window: that is a human merge-day checklist line in the contract.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const ENV_FILE = path.join(ROOT, "supabase/tests/overseer_slice2/stamps.env");
const FILE_DIRS = ["supabase/migrations", "supabase/rollbacks", "supabase/tests/overseer_slice2"];

export function parseStamps(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => {
    const i = l.indexOf("=");
    return { slug: l.slice(0, i).trim(), stamp: l.slice(i + 1).trim() };
  });
}

/** files: [{ name, text }]. Returns a list of problems (empty = pass). */
export function checkStamps(entries, files) {
  const problems = [];
  for (const e of entries) if (!/^\d{14}$/.test(e.stamp) || !e.slug) problems.push(`bad line: ${e.slug}=${e.stamp}`);
  // (ii) strictly increasing, in the order the lines are written (= apply order)
  for (let i = 1; i < entries.length; i++) {
    if (!(entries[i].stamp > entries[i - 1].stamp)) problems.push(`not increasing: ${entries[i - 1].slug} ${entries[i - 1].stamp} >= ${entries[i].slug} ${entries[i].stamp}`);
  }
  for (const e of entries) {
    const mine = files.filter((f) => f.name.includes(e.slug));
    for (const f of mine) {
      // (i) the stamp in a migration's NAME equals the map entry (a rollback is named <stamp>_rollback_<slug>.sql and follows the same stamp)
      const m = /^(\d{14})_(rollback_)?(.+)\.sql$/.exec(f.name);
      if (m && m[3] === e.slug && m[1] !== e.stamp) problems.push(`name stamp ${m[1]} != stamps.env ${e.stamp} for ${f.name}`);
      // (iii) no 14-digit stamp inside the text
      if (/(?<!\d)\d{14}(?!\d)/.test(f.text)) problems.push(`14-digit stamp inside the text of ${f.name}`);
    }
  }
  return problems;
}

function readFiles() {
  const out = [];
  for (const d of FILE_DIRS) {
    const dir = path.join(ROOT, d);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) if (name.endsWith(".sql")) out.push({ name, text: fs.readFileSync(path.join(dir, name), "utf8") });
  }
  return out;
}

describe("Slice 2 stamps (stamps.env)", () => {
  const entries = parseStamps(fs.readFileSync(ENV_FILE, "utf8"));
  it("lists the eight Slice 2 migrations in apply order (six first-set, visit core, S8a sweep), with no S4/S3b/S8/S9 line", () => {
    expect(entries.map((e) => e.stamp)).toEqual([
      "20261203160000", "20261203161000", "20261203162000", "20261203163000", "20261203164000", "20261203164100",
      "20261203165000", "20261203166000",
    ]);
    expect(entries.every((e) => !e.stamp.startsWith("20261205"))).toBe(true);
  });
  it("the real files pass (i), (ii) and (iii)", () => {
    expect(checkStamps(entries, readFiles())).toEqual([]);
  });
});

describe("the stamps check catches each failure it is meant to catch", () => {
  const entries = [{ slug: "a_one", stamp: "20261203160000" }, { slug: "b_two", stamp: "20261203161000" }];
  it("passes a clean set, and a set with no files yet", () => {
    expect(checkStamps(entries, [{ name: "20261203160000_a_one.sql", text: "select 1;" }])).toEqual([]);
    expect(checkStamps(entries, [])).toEqual([]);
  });
  it("(i) a file whose name stamp differs from the map", () => {
    expect(checkStamps(entries, [{ name: "20261203160500_a_one.sql", text: "" }])[0]).toMatch(/name stamp 20261203160500 != stamps.env 20261203160000/);
  });
  it("(ii) equal or decreasing stamps", () => {
    expect(checkStamps([entries[1], entries[0]], [])[0]).toMatch(/not increasing/);
    expect(checkStamps([entries[0], { slug: "c", stamp: entries[0].stamp }], [])[0]).toMatch(/not increasing/);
  });
  it("(iii) a stamp inside a migration, a seed or a rollback text", () => {
    for (const name of ["20261203160000_a_one.sql", "20261203160000_rollback_a_one.sql", "20261203160000_a_one_seed.sql"]) {
      expect(checkStamps(entries, [{ name, text: "-- applied as 20261203160000\n" }]).join()).toMatch(/14-digit stamp inside/);
    }
  });
  it("(iii) does not trip on shorter or longer digit runs", () => {
    expect(checkStamps(entries, [{ name: "20261203160000_a_one.sql", text: "select 1234567890123, 123456789012345;" }])).toEqual([]);
  });
});
