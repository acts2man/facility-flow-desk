// stripe-ping is an unauthenticated live function with no source in the repo (docs/security/SEC_D_STRIPE_PING.md). The decision to
// delete it rests on "nothing here calls it". This fails if a caller appears, or if a source file is added, so the decision
// is revisited on purpose rather than by accident.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["src", "supabase", "scripts", ".github", "docs"];
const SKIP_DIR = new Set(["node_modules", ".git"]);
// The files that discuss the function on purpose.
const ALLOWED = new Set([
  "docs/security/SEC_D_STRIPE_PING.md",
  "supabase/rollbacks/edge-functions/stripe-ping.live-v72.index.ts.txt",
  "src/lib/__tests__/stripePingNoCaller.test.js",
]);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) yield* walk(p);
    else if (s.size < 2_000_000) yield p;
  }
}

describe("stripe-ping", () => {
  it("has no source folder in supabase/functions (it was never in the repo)", () => {
    expect(existsSync("supabase/functions/stripe-ping")).toBe(false);
  });
  it("is not declared in config.toml", () => {
    expect(readFileSync("supabase/config.toml", "utf8")).not.toMatch(/stripe-ping/);
  });
  it("is referenced by no file in src / supabase / scripts / .github other than its own write-up", () => {
    const hits = [];
    for (const root of ROOTS) {
      if (!existsSync(root)) continue;
      for (const f of walk(root)) {
        if (ALLOWED.has(f)) continue;
        if (/\.(png|jpg|jpeg|gif|ico|pdf|woff2?)$/i.test(f)) continue;
        if (/stripe-ping|stripe_ping/i.test(readFileSync(f, "utf8"))) hits.push(f);
      }
    }
    expect(hits).toEqual([]);
  });
  it("the archived live source reads a balance and writes nothing (what the write-up says)", () => {
    const src = readFileSync("supabase/rollbacks/edge-functions/stripe-ping.live-v72.index.ts.txt", "utf8");
    expect(src).toContain("https://api.stripe.com/v1/balance");
    expect(src).not.toMatch(/method:\s*["'](POST|DELETE|PUT|PATCH)/i);
    expect(src).not.toMatch(/Deno\.env\.get\(["']STRIPE_SECRET_KEY_/);
  });
});
