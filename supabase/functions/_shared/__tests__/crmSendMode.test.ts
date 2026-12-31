// CRM_SEND_AUTH_MODE: the lock is the default; only the exact word "log" turns it off.
import { describe, it, expect } from "vitest";
import { resolveCrmSendAuthMode } from "../crmSendMode";

describe("resolveCrmSendAuthMode", () => {
  it("an unset secret ENFORCES (was: log-only)", () => {
    expect(resolveCrmSendAuthMode(undefined)).toBe("enforce");
    expect(resolveCrmSendAuthMode(null)).toBe("enforce");
    expect(resolveCrmSendAuthMode("")).toBe("enforce");
    expect(resolveCrmSendAuthMode("   ")).toBe("enforce");
  });
  it("the word enforce, in any case, enforces", () => {
    expect(resolveCrmSendAuthMode("enforce")).toBe("enforce");
    expect(resolveCrmSendAuthMode(" ENFORCE ")).toBe("enforce");
  });
  it("a typo or an 'off'-looking value does NOT open the function", () => {
    for (const v of ["enforced", "off", "false", "0", "disabled", "none", "logg", "log-only", "l0g"]) {
      expect(resolveCrmSendAuthMode(v)).toBe("enforce");
    }
  });
  it("only the exact word log (any case, trimmed) is log-only", () => {
    expect(resolveCrmSendAuthMode("log")).toBe("log");
    expect(resolveCrmSendAuthMode(" LOG ")).toBe("log");
  });
});
