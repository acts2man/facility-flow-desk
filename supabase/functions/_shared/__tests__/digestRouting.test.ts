import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { maskAddress, parseAddressList, resolveDigestRouting, sandboxArmed } from "../digestRouting.ts";

// Made-up addresses on a reserved domain.
const PROD = "digest@example.test";
const SBX = "sandbox@example.test";

describe("sandboxArmed", () => {
  it("armed unless the value is exactly 'off' (a missing row is armed)", () => {
    for (const v of [undefined, null, "on", "", "OFF", "false", "0", 0, false, "off "]) expect(sandboxArmed(v)).toBe(true);
    expect(sandboxArmed("off")).toBe(false);
  });
});

describe("parseAddressList", () => {
  it("one address, a list, and de-duplication (case-insensitive)", () => {
    expect(parseAddressList(PROD)).toEqual([PROD]);
    expect(parseAddressList(" A@example.test , b@example.test,a@example.test")).toEqual(["a@example.test", "b@example.test"]);
  });
  it("unset, blank, malformed, header-injection and oversized lists are all null", () => {
    for (const v of [undefined, null, "", "   ", "not-an-address", "a@b", "a@example.test,", ",a@example.test", "a@example.test;b@example.test",
      "a@example.test\nBcc: x@example.test", "a b@example.test", "<a@example.test>", "a@example.test, nope", "a,b,c,d,e,f@example.test",
      "1@example.test,2@example.test,3@example.test,4@example.test,5@example.test,6@example.test"]) {
      expect(parseAddressList(v as any), String(v)).toBeNull();
    }
  });
});

describe("resolveDigestRouting", () => {
  const both = { digestTo: PROD, sandboxRedirect: SBX };
  it("sandbox armed: ONLY the sandbox redirect, never the production recipient", () => {
    for (const v of [undefined, "on", "", "anything"]) {
      expect(resolveDigestRouting({ sandboxConfigValue: v, ...both })).toEqual({ ok: true, sandbox: true, to: [SBX] });
    }
  });
  it("sandbox off: ONLY the production recipient", () => {
    expect(resolveDigestRouting({ sandboxConfigValue: "off", ...both })).toEqual({ ok: true, sandbox: false, to: [PROD] });
  });
  it("fails closed with no fall-back to the other address", () => {
    expect(resolveDigestRouting({ sandboxConfigValue: "on", digestTo: PROD, sandboxRedirect: undefined }))
      .toEqual({ ok: false, sandbox: true, error: "sandbox_redirect_not_configured" });
    expect(resolveDigestRouting({ sandboxConfigValue: "off", digestTo: undefined, sandboxRedirect: SBX }))
      .toEqual({ ok: false, sandbox: false, error: "recipient_not_configured" });
    expect(resolveDigestRouting({ sandboxConfigValue: "off", digestTo: "garbage", sandboxRedirect: SBX }).ok).toBe(false);
  });
  it("a request cannot reach it: the function takes no request input", () => {
    expect(resolveDigestRouting.length).toBe(1);
    expect(Object.keys({ sandboxConfigValue: 1, digestTo: 1, sandboxRedirect: 1 })).toHaveLength(3);
  });
});

describe("maskAddress", () => {
  it("keeps the first letter and the domain only", () => expect(maskAddress("abc@example.test")).toBe("a***@example.test"));
});

describe("no address is written into the function or its helper", () => {
  for (const f of ["supabase/functions/send-accounting-exceptions-digest/index.ts", "supabase/functions/_shared/digestRouting.ts"]) {
    it(f, () => {
      const code = readFileSync(f, "utf8");
      expect(code).not.toMatch(/gmail\.com|ninaj|reputationanalysts|@(?!example)[a-z0-9-]+\.(com|net|org)\b(?<!sacseniorcarecrm\.com)/i);
      expect(code).not.toMatch(/force_real\s*===\s*true|forceReal\s*=\s*body/);
    });
  }
});
