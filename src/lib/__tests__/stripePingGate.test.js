// stripe-ping: declared so a merge deploys it with JWT on, and it answers only an active platform admin or the service role.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("stripe-ping is gated", () => {
  it("is declared in config.toml with verify_jwt = true", () => {
    expect(read("supabase/config.toml")).toMatch(/\[functions\.stripe-ping\]\s*\nverify_jwt = true/);
  });
  it("refuses before reading the Stripe key unless the caller is an active admin or the service role", () => {
    const src = read("supabase/functions/stripe-ping/index.ts");
    const gate = src.indexOf("if (!(await callerIsAllowed(req))) return json({ error: \"unauthorized\" }, 401);");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(src.indexOf("Deno.env.get(\"STRIPE_SECRET_KEY\")"));
    expect(src).toMatch(/p\.is_active === true && p\.role === "admin"/);
    expect(src).not.toMatch(/livemode[^]*secret/i);
  });
  it("is not listed as a public function", () => {
    expect(read(".github/public-edge-functions.txt")).not.toMatch(/^stripe-ping:/m);
  });
  it("nothing in the app calls it", () => {
    const hits = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
        const rel = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== "__tests__") walk(rel); }
        else if (/\.(jsx?|tsx?)$/.test(e.name) && /stripe-ping|stripePing/.test(read(rel))) hits.push(rel);
      }
    };
    walk("src");
    expect(hits).toEqual([]);
  });
});
