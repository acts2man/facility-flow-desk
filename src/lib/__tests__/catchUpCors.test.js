import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The browser can only read an Edge Function's answer when that answer carries
// Access-Control-Allow-Origin. triggerCatchUpOnProfileCreate used to set it on
// the preflight only, so every activation showed "Catch-up billing did not run"
// although the invoice had been created (2026-12-22, two activations).
const src = readFileSync(
  resolve(__dirname, "../../../supabase/functions/triggerCatchUpOnProfileCreate/index.ts"),
  "utf8",
);
const config = readFileSync(resolve(__dirname, "../../../supabase/config.toml"), "utf8");

describe("triggerCatchUpOnProfileCreate CORS", () => {
  it("wraps every response in withCors", () => {
    expect(src).toMatch(/Deno\.serve\(async \(req\) => withCors\(await handleRequest\(req\)\)\)/);
    expect(src.match(/Deno\.serve\(/g)).toHaveLength(1);
  });

  it("withCors sets Access-Control-Allow-Origin", () => {
    expect(src).toMatch(/'Access-Control-Allow-Origin': '\*'/);
    expect(src).toMatch(/function withCors\(res\)[\s\S]*headers\.set\(k, v\)/);
  });

  it("is declared in config.toml with JWT verification on, so a merge deploys it", () => {
    expect(config).toMatch(/\[functions\.triggerCatchUpOnProfileCreate\]\s*\nverify_jwt = true/);
  });
});
