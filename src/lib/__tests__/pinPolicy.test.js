import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { PIN_LENGTH, PIN_RE, pinDigits } from "@/lib/pinPolicy";

const root = join(__dirname, "..", "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "__tests__") walk(p, out); }
    else if (/\.(jsx?|tsx?)$/.test(name)) out.push(p);
  }
  return out;
}

// One PIN for everything (SSNs, tax IDs, secrets, passwords, locked documents).
describe("the one PIN", () => {
  it("is 6 digits", () => {
    expect(PIN_LENGTH).toBe(6);
    expect(PIN_RE.test("123456")).toBe(true);
    expect(PIN_RE.test("1234")).toBe(false);
    expect(pinDigits("12a34-5678")).toBe("123456");
  });

  it("the server agrees: set and check both require 6 digits", () => {
    const sql = read("supabase/migrations/20261007015640_unified_six_digit_pin.sql");
    expect(sql).toContain("p_new_pin !~ '^\\d{6}$'");
    expect(sql).toContain("p_pin ~ '^\\d{6}$'");
    expect(sql).toContain("c_max_attempts constant int      := 5;");
    expect(sql).toContain("interval '15 minutes'");
  });

  it("no screen still checks or caps a PIN at 4 digits", () => {
    const offenders = walk(join(root, "src")).filter((f) => {
      const s = readFileSync(f, "utf8");
      return /\\d\{4\}\$\/\.test\((pin|pinForm)/.test(s) || /4-Digit PIN|4-digit PIN|SSN access PIN/.test(s);
    });
    expect(offenders).toEqual([]);
  });

  it("there is one PIN section and one reset, not a second 'document PIN'", () => {
    const files = walk(join(root, "src")).map((f) => readFileSync(f, "utf8")).join("\n");
    expect(files).not.toMatch(/Sensitive Document PIN|SensitiveDocPinSection|admin_reset_sensitive_doc_pin/);
  });
});
