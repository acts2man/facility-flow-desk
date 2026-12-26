// Regression tests for the server-side protected-path gate (hardening increment).
// Each block reproduces a finding from the independent security review and fails on the pre-hardening code.
// Everything runs in throwaway git repositories under the OS temp dir; nothing touches the real repo.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { evaluateChange, matchesGlob, unusualPathReason, mentionedName } from "../../../../scripts/lib/protectedPaths.mjs";
import { changedFiles, parseRawZ, assertComplete } from "../../../../scripts/lib/changeSet.mjs";

const ROOT = join(__dirname, "../../../..");
const rules = JSON.parse(readFileSync(join(ROOT, "docs/agent/protected-paths.json"), "utf8"));
const contentGlobs = rules.rules.flatMap((r) => [...(r.contentTokens || []), ...(r.contentPatterns || [])].flatMap((c) => c.appliesTo));
const needsPatch = (p) => contentGlobs.some((g) => matchesGlob(g, p));
const tierOf = (files) => evaluateChange(rules, files).requiredTier;
const mig = (sql) => [{ filename: "supabase/migrations/20261104000001_x.sql", status: "added", patch: sql.split("\n").map((l) => "+" + l).join("\n") }];

const g = (cwd, ...a) => execFileSync("git", a, { cwd, stdio: ["ignore", "pipe", "pipe"] });
let repo;
beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "gate-hardening-"));
  g(repo, "init", "-q", "-b", "main");
  g(repo, "config", "user.email", "t@example.invalid");
  g(repo, "config", "user.name", "t");
  g(repo, "config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "README.md"), "base\n");
  g(repo, "add", "-A");
  g(repo, "commit", "-qm", "base");
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

/** Commit `mutate(dir)` on a fresh branch off main and return the branch name. */
function branch(name, mutate) {
  g(repo, "checkout", "-q", "-B", name, "main");
  mutate(repo);
  g(repo, "add", "-A");
  g(repo, "commit", "-qm", name, "--allow-empty");
  g(repo, "checkout", "-q", "main");
  return name;
}
const classify = (head) => {
  const { files } = changedFiles({ cwd: repo, base: "main", head, needsPatch });
  return { files, ...evaluateChange(rules, files) };
};

describe("H1: the GitHub 3,000-file listing cap no longer hides protected files", () => {
  it("a protected file that is #3001+ is still found (git has no cap)", () => {
    const b = branch("pad-3001", (d) => {
      mkdirSync(join(d, "pad"), { recursive: true });
      for (let i = 0; i < 3001; i++) writeFileSync(join(d, "pad", `f${i}.md`), "");
      mkdirSync(join(d, ".claude/agents"), { recursive: true });
      writeFileSync(join(d, ".claude/agents/zzz.md"), "evil\n");
    });
    const r = classify(b);
    expect(r.files.length).toBe(3002);
    expect(r.requiredTier).toBeGreaterThanOrEqual(2);
    expect(r.findings.some((f) => f.file === ".claude/agents/zzz.md")).toBe(true);
  }, 60000);
  it("assertComplete fails closed when git lists fewer files than GitHub reports", () => {
    expect(() => assertComplete(new Array(5).fill({}), 9)).toThrow(/incomplete/);
    expect(assertComplete(new Array(9).fill({}), 9)).toHaveLength(9);
    expect(assertComplete(new Array(10).fill({}), 9)).toHaveLength(10); // renames list longer, never shorter
  });
});

describe("H2: line terminators and odd characters in file names cannot hide a path", () => {
  it.each([
    ["newline", ".claude/hooks/a\nb.mjs"],
    ["carriage return", ".claude/hooks/a\rb.mjs"],
    ["U+2028", ".claude/hooks/a b.mjs"],
    ["U+2029", ".claude/hooks/a b.mjs"],
    ["tab", ".claude/hooks/a\tb.mjs"],
    ["RTL override", ".claude/hooks/‮b.mjs"],
  ])("%s in a protected directory is tier >= 2 by the glob alone", (_n, filename) => {
    expect(tierOf([{ filename, status: "added", patch: "+x" }])).toBeGreaterThanOrEqual(2);
  });
  it("** matches across line terminators", () => {
    expect(matchesGlob(".claude/**", ".claude/hooks/a\nb.mjs")).toBe(true);
    expect(matchesGlob("**/*.sql", "a/b\nc/d.sql")).toBe(true);
  });
  it("any unusual name is tier 3 on its own, even OUTSIDE protected directories", () => {
    for (const filename of ["docs/a\nb.md", "docs/a b.md", "docs/\u0000x.md", "docs/../../x", "docs//x", "docs/bad�.md"]) {
      expect(tierOf([{ filename, status: "added", patch: "+x" }]), JSON.stringify(filename)).toBe(3);
    }
    expect(unusualPathReason("src/pages/Résumé.jsx")).toBeNull(); // ordinary non-ASCII is fine
  });
  it("end to end in a real repository: a newline name is tier 3 (was tier 0)", () => {
    const b = branch("nl", (d) => {
      mkdirSync(join(d, ".claude/hooks"), { recursive: true });
      writeFileSync(join(d, ".claude/hooks/a\nb.mjs"), "x");
    });
    const r = classify(b);
    expect(r.files.map((f) => f.filename)).toEqual([".claude/hooks/a\nb.mjs"]);
    expect(r.requiredTier).toBe(3);
  });
  it("parseRawZ keeps names with newlines, colons and spaces intact and rejects malformed output", () => {
    const rec = (mode, path) => `:100644 ${mode} ${"a".repeat(40)} ${"b".repeat(40)} M\0${path}\0`;
    const out = rec("100644", "a\nb") + rec("100644", ":weird name") + rec("120000", "link");
    const files = parseRawZ(out);
    expect(files.map((f) => f.filename)).toEqual(["a\nb", ":weird name", "link"]);
    expect(files[2].mode).toBe("120000");
    expect(() => parseRawZ(":100644 100644 a b M\0")).toThrow(/malformed/);
    expect(() => parseRawZ("garbage\0path\0")).toThrow(/malformed/);
  });
  it("a rename counts for BOTH paths (old name is a delete, new name an add)", () => {
    // the old file must already exist on main, otherwise there is nothing to delete
    mkdirSync(join(repo, "docs"), { recursive: true });
    writeFileSync(join(repo, "docs/x.md"), "1\n");
    g(repo, "add", "-A");
    g(repo, "commit", "-qm", "docs/x.md on main");
    const b = branch("rename", (d) => {
      mkdirSync(join(d, ".claude"), { recursive: true });
      g(d, "mv", "docs/x.md", ".claude/x.md");
    });
    const { files } = changedFiles({ cwd: repo, base: "main", head: b });
    expect(files.map((f) => `${f.status}:${f.filename}`).sort()).toEqual(["added:.claude/x.md", "removed:docs/x.md"]);
    expect(evaluateChange(rules, files).requiredTier).toBeGreaterThanOrEqual(2);
  });
  it("a symlink or submodule anywhere is tier 3", () => {
    expect(tierOf([{ filename: "docs/innocent", status: "added", mode: "120000", old_mode: "000000", patch: "+x" }])).toBe(3);
    expect(tierOf([{ filename: "vendor/sub", status: "added", mode: "160000", old_mode: "000000", patch: "" }])).toBe(3);
    const b = branch("symlink", (d) => {
      mkdirSync(join(d, "docs"), { recursive: true });
      symlinkSync("../.claude", join(d, "docs/innocent"));
    });
    expect(classify(b).requiredTier).toBe(3);
  });
});

describe("H3: a locked billing/payment function cannot be downgraded to tier 2 by rewording", () => {
  const BILLING = "claim_invoice_number";
  it.each([
    ["plain create or replace", `create or replace function public.${BILLING}() returns int as $$ select 1 $$ language sql;`],
    ["name on the next line", `create or replace function\npublic.${BILLING}() returns int as $$ select 1 $$ language sql;`],
    ["quoted schema and name", `create or replace function "public"."${BILLING}"() returns int as $$ select 1 $$ language sql;`],
    ["comment between schema and name", `create or replace function public./**/${BILLING}() returns int as $$ select 1 $$ language sql;`],
    ["_2 copy", `create function public.${BILLING}_2() returns int as $$ select 1 $$ language sql;`],
    ["alter function", `alter function public.${BILLING}() security invoker;`],
    ["drop function", `drop function if exists public.run_recurring_billing();`],
    ["grant execute", `grant execute on function public.record_payment(uuid) to anon;`],
    ["revoke", `revoke all on function public.generate_disbursement_batch(uuid) from authenticated;`],
    ["comment on function", `comment on function public.can_run_payout() is 'x';`],
    ["upper case", `CREATE OR REPLACE FUNCTION PUBLIC.${BILLING.toUpperCase()}() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;`],
    ["unicode-escaped identifier", `create function public.U&"claim\\005finvoice_number"() returns int as $$ select 1 $$ language sql;`],
    ["a trigger that calls it", `create trigger t before insert on invoice for each row execute function public.${BILLING}();`],
  ])("%s -> tier 3", (_n, sql) => {
    expect(tierOf(mig(sql))).toBe(3);
  });
  it("an unrelated migration is tier 2 (migrations are always owner-reviewed), not 3", () => {
    expect(tierOf(mig("alter table resident add column nickname text;"))).toBe(2);
  });
  it("a name that only CONTAINS a locked word elsewhere does not match (identifier prefix only)", () => {
    expect(mentionedName("select myclaim_invoice_number_x", [BILLING])).toBeNull();
    expect(mentionedName("select claim_invoice_number_2()", [BILLING])).toBe(BILLING);
  });
  it("an unscannable migration (binary / diff unavailable) fails closed to its rule tier", () => {
    const r = evaluateChange(rules, [{ filename: "supabase/migrations/20261104000002_big.sql", status: "added", patch: null }]);
    expect(r.requiredTier).toBe(3);
  });
  it("end to end in a real repository: a line-split _2 rewrite is tier 3 (was tier 2)", () => {
    const b = branch("tier3", (d) => {
      mkdirSync(join(d, "supabase/migrations"), { recursive: true });
      writeFileSync(join(d, "supabase/migrations/20261104000001_x.sql"), `create or replace function\n public./**/${BILLING}_2() returns int as $$ select 1 $$ language sql;\n`);
    });
    expect(classify(b).requiredTier).toBe(3);
  });
});

describe("approval is not decided here", () => {
  it("no comment/label parsing remains in the gate code", () => {
    for (const f of ["scripts/check-protected-paths.mjs", "scripts/lib/protectedPaths.mjs", "scripts/lib/changeSet.mjs"]) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src, f).not.toMatch(/authorize-protected/);
      expect(src, f).not.toMatch(/issues\/\$\{?pr\}?\/comments|\/reviews\?/);
    }
  });
  it("an ordinary docs change is tier 0 and the clean branch classifies as 0", () => {
    const b = branch("clean", (d) => {
      mkdirSync(join(d, "docs"), { recursive: true });
      writeFileSync(join(d, "docs/note.md"), "hi\n");
    });
    expect(classify(b).requiredTier).toBe(0);
  });
});

describe("hardening wiring files", () => {
  const read = (p) => readFileSync(join(ROOT, p), "utf8");
  it("the workflow has a tier-3 environment job and a final gate that fails closed", () => {
    const wf = read(".github/workflows/protected-paths.yml");
    expect(wf).toMatch(/environment:\s*tier3-billing/);
    expect(wf).toMatch(/name:\s*protected-paths-gate/);
    expect(wf).toMatch(/fetch-depth:\s*0/);
    expect(wf).not.toMatch(/authorize-protected/);
    expect(wf).not.toMatch(/issues:\s*read/); // comments are no longer read at all
  });
  it("CODEOWNERS starts with a catch-all so every PR needs the owner", () => {
    const first = read(".github/CODEOWNERS").split("\n").filter((l) => l.trim() && !l.startsWith("#"))[0];
    expect(first).toMatch(/^\*\s+@acts2man$/);
  });
  it("required check names are unique job names that exist in the workflows", () => {
    const ci = read(".github/workflows/ci.yml");
    for (const n of ["ci-test", "ci-build", "ci-lint-ratchet", "ci-sql-proofs-extra"]) expect(ci).toContain(`name: ${n}`);
    expect(dirname("x")).toBeTruthy();
  });
});
