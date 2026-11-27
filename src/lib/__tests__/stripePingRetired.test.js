// stripe-ping was an open (verify_jwt=false, no check) function that called Stripe with the global key.
// It exists only live. This keeps it from coming back into the repository un-gated, and keeps the
// retirement runbook honest: nothing in the code base may reference it.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SKIP = new Set(["node_modules", ".git", "dist", "build", ".netlify"]);
const SELF = ["src/lib/__tests__/stripePingRetired.test.js", "docs/runbooks/retire-stripe-ping.md"].map((p) => path.join(ROOT, p));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|jsx|ts|tsx|sql|toml|yml|yaml|json|md|mjs|sh)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("stripe-ping is retired", () => {
  it("has no function folder", () => {
    expect(fs.existsSync(path.join(ROOT, "supabase/functions/stripe-ping"))).toBe(false);
  });
  it("is not declared in supabase/config.toml", () => {
    expect(fs.readFileSync(path.join(ROOT, "supabase/config.toml"), "utf8")).not.toMatch(/stripe-ping/);
  });
  it("is referenced by nothing except its own runbook and this test", () => {
    const hits = [];
    for (const dir of ["src", "supabase", "scripts", ".github", "docs"]) {
      const d = path.join(ROOT, dir);
      if (!fs.existsSync(d)) continue;
      for (const f of walk(d)) {
        if (SELF.includes(f)) continue;
        if (/stripe[-_]ping/i.test(fs.readFileSync(f, "utf8"))) hits.push(path.relative(ROOT, f));
      }
    }
    expect(hits).toEqual([]);
  });
  it("the runbook says how to delete it and what was not checked", () => {
    const doc = fs.readFileSync(path.join(ROOT, "docs/runbooks/retire-stripe-ping.md"), "utf8");
    expect(doc).toContain("supabase functions delete stripe-ping");
    expect(doc).toContain("Not checked");
  });
});
