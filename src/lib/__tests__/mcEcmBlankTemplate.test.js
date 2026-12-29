import { describe, it, expect } from "vitest";
import fs from "node:fs";
import crypto from "node:crypto";

const dir = "supabase/functions/fill-mc-ecm-referral";
const tpl = fs.readFileSync(`${dir}/blankTemplate.ts`, "utf8");
const idx = fs.readFileSync(`${dir}/index.ts`, "utf8");

describe("fill-mc-ecm-referral built-in blank form", () => {
  it("decodes to the PDF its sha256 names", () => {
    const b64 = [...tpl.matchAll(/^ {2}"([A-Za-z0-9+/=]+)",$/gm)].map((m) => m[1]).join("");
    const sha = tpl.match(/BLANK_TEMPLATE_SHA256 = "([0-9a-f]{64})"/)[1];
    const bytes = Buffer.from(b64, "base64");
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(crypto.createHash("sha256").update(bytes).digest("hex")).toBe(sha);
  });
  it("is used only when no stored copy was read and no override was asked for", () => {
    expect(idx).toContain('import { BLANK_TEMPLATE_BASE64 } from "./blankTemplate.ts"');
    expect(idx).toMatch(/else if \(!payload\?\.template_bucket && !payload\?\.template_path\)/);
  });
});
