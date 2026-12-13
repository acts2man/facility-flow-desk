// Who may call issue-timesheet-links (security audit 2026-12-12, finding E1).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { cronTokenOk, linkManagerAllowed } from "../timesheetLinkCaller.ts";

// Test-only values; not real tokens.
const SECRET = "s".repeat(40);

describe("cronTokenOk", () => {
  it("opens only on an exact match", () => {
    expect(cronTokenOk(SECRET, SECRET)).toBe(true);
    expect(cronTokenOk(SECRET.slice(1) + "x", SECRET)).toBe(false);
    expect(cronTokenOk(SECRET + "x", SECRET)).toBe(false);
  });
  it("is closed when the secret is unset or empty, even if the caller sends the same empty value", () => {
    for (const configured of [undefined, null, ""]) {
      expect(cronTokenOk("", configured as never)).toBe(false);
      expect(cronTokenOk(undefined, configured as never)).toBe(false);
      expect(cronTokenOk("anything", configured as never)).toBe(false);
    }
  });
  it("refuses a missing, empty or non-string token", () => {
    for (const p of [undefined, null, "", 0, 1, {}, [], true]) expect(cronTokenOk(p, SECRET)).toBe(false);
  });
});

describe("linkManagerAllowed", () => {
  it("passes only a clean true", () => {
    expect(linkManagerAllowed({ data: true, error: null })).toBe(true);
  });
  it("fails closed on false, null, an error, a truthy non-boolean or no answer", () => {
    expect(linkManagerAllowed({ data: false, error: null })).toBe(false);
    expect(linkManagerAllowed({ data: null, error: null })).toBe(false);
    expect(linkManagerAllowed({ data: true, error: { message: "boom" } })).toBe(false);
    expect(linkManagerAllowed({ data: "true", error: null })).toBe(false);
    expect(linkManagerAllowed({ data: 1, error: null })).toBe(false);
    expect(linkManagerAllowed(null)).toBe(false);
    expect(linkManagerAllowed(undefined)).toBe(false);
  });
});

describe("issue-timesheet-links wiring", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../issue-timesheet-links/index.ts"), "utf8");
  it("asks the role predicate with the CALLER's client, before any service-role client exists", () => {
    const gate = src.indexOf('userClient.rpc("can_manage_timesheet_links")');
    const service = src.indexOf("SUPABASE_SERVICE_ROLE_KEY");
    expect(gate).toBeGreaterThan(0);
    expect(service).toBeGreaterThan(gate);
    expect(src).toMatch(/if \(!allowed\) return json\(\{ ok: false, error: "forbidden" \}, 403\)/);
  });
  it("no longer compares the cron token with ===", () => {
    expect(src).not.toMatch(/cron_token\s*===\s*CRON_TOKEN/);
    expect(src).toMatch(/cronTokenOk\(opts\?\.cron_token, CRON_TOKEN\)/);
  });
  it("still refuses a browser override and an unbounded send", () => {
    expect(src).toMatch(/override_not_permitted/);
    expect(src).toMatch(/only_shift_ids_required/);
    expect(src).toMatch(/too_many_shifts/);
  });
});
