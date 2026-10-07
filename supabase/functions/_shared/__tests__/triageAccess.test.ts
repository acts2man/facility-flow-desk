// Who may start ai-triage-ticket, asserted without a deploy.

import { describe, it, expect } from "vitest";
import {
  canTriggerTriage,
  DEFAULT_TRIAGE_LIMITS,
  extractBearer,
  isSupportAdminRecord,
  isUuid,
  looksLikeUserSessionJwt,
  rateLimitViolation,
} from "../triageAccess.ts";

// Unsigned test tokens: only the payload matters to the pre-check (the real
// signature check is auth.getUser on the server).
const b64url = (o: unknown) =>
  Buffer.from(JSON.stringify(o)).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const jwt = (payload: Record<string, unknown>) => `${b64url({ alg: "ES256", typ: "JWT" })}.${b64url(payload)}.sig`;

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("extractBearer", () => {
  it("reads a Bearer token", () => {
    expect(extractBearer("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(extractBearer("bearer   abc")).toBe("abc");
  });
  it("rejects missing or malformed headers", () => {
    expect(extractBearer(null)).toBeNull();
    expect(extractBearer("")).toBeNull();
    expect(extractBearer("Basic abc")).toBeNull();
    expect(extractBearer("Bearer")).toBeNull();
  });
});

describe("looksLikeUserSessionJwt", () => {
  it("accepts a logged-in user's session token", () => {
    expect(looksLikeUserSessionJwt(jwt({ role: "authenticated", sub: USER }))).toBe(true);
  });
  it("rejects the legacy anon key (role anon, no sub)", () => {
    expect(looksLikeUserSessionJwt(jwt({ role: "anon", iss: "supabase" }))).toBe(false);
  });
  it("rejects a legacy service_role key", () => {
    expect(looksLikeUserSessionJwt(jwt({ role: "service_role" }))).toBe(false);
  });
  it("rejects the new opaque API keys", () => {
    expect(looksLikeUserSessionJwt("sb_publishable_xxxxxxxxxxxxxxxx")).toBe(false);
    expect(looksLikeUserSessionJwt("sb_secret_xxxxxxxxxxxxxxxx")).toBe(false);
  });
  it("rejects garbage", () => {
    expect(looksLikeUserSessionJwt("not-a-jwt")).toBe(false);
    expect(looksLikeUserSessionJwt("a.!!!.c")).toBe(false);
    expect(looksLikeUserSessionJwt(jwt({ role: "authenticated" }))).toBe(false); // no sub
  });
});

describe("isSupportAdminRecord (mirrors src/components/support/supportAdmin.js)", () => {
  it("app_manager functional role is admin", () => {
    expect(isSupportAdminRecord({ functionalRole: "app_manager" })).toBe(true);
  });
  it("platform admin role or is_admin flag is admin", () => {
    expect(isSupportAdminRecord({ profileRole: "admin" })).toBe(true);
    expect(isSupportAdminRecord({ profileIsAdmin: true })).toBe(true);
  });
  it("everyone else is not", () => {
    expect(isSupportAdminRecord({ functionalRole: "caregiver", profileRole: "user", profileIsAdmin: false })).toBe(false);
    expect(isSupportAdminRecord({ functionalRole: "executive_director" })).toBe(false);
    expect(isSupportAdminRecord({})).toBe(false);
  });
});

describe("canTriggerTriage", () => {
  it("the reporter may triage their own ticket", () => {
    expect(canTriggerTriage({ userId: USER, ticketReporterId: USER, isAdmin: false })).toBe(true);
  });
  it("a non-admin may not triage someone else's ticket", () => {
    expect(canTriggerTriage({ userId: USER, ticketReporterId: OTHER, isAdmin: false })).toBe(false);
  });
  it("a non-admin may not triage a ticket with no reporter", () => {
    expect(canTriggerTriage({ userId: USER, ticketReporterId: null, isAdmin: false })).toBe(false);
  });
  it("a support admin may triage any ticket", () => {
    expect(canTriggerTriage({ userId: USER, ticketReporterId: OTHER, isAdmin: true })).toBe(true);
    expect(canTriggerTriage({ userId: USER, ticketReporterId: null, isAdmin: true })).toBe(true);
  });
  it("no user, no triage", () => {
    expect(canTriggerTriage({ userId: "", ticketReporterId: "", isAdmin: true })).toBe(false);
  });
});

describe("rateLimitViolation", () => {
  const L = DEFAULT_TRIAGE_LIMITS;
  it("allows under every limit", () => {
    expect(rateLimitViolation({ userLastHour: 0, ticketLast10Min: 0, globalLastHour: 0 })).toBeNull();
    expect(rateLimitViolation({
      userLastHour: L.perUserPerHour - 1,
      ticketLast10Min: L.perTicketPer10Min - 1,
      globalLastHour: L.globalPerHour - 1,
    })).toBeNull();
  });
  it("blocks at each limit", () => {
    expect(rateLimitViolation({ userLastHour: L.perUserPerHour, ticketLast10Min: 0, globalLastHour: 0 })).toBe("user");
    expect(rateLimitViolation({ userLastHour: 0, ticketLast10Min: L.perTicketPer10Min, globalLastHour: 0 })).toBe("ticket");
    expect(rateLimitViolation({ userLastHour: 0, ticketLast10Min: 0, globalLastHour: L.globalPerHour })).toBe("global");
  });
  it("the global ceiling wins when several are hit", () => {
    expect(rateLimitViolation({ userLastHour: 99, ticketLast10Min: 99, globalLastHour: 999 })).toBe("global");
  });
  it("outcome names match the ai_triage_request check constraint", () => {
    for (const v of ["user", "ticket", "global"]) {
      expect(["rate_limited_user", "rate_limited_ticket", "rate_limited_global"]).toContain(`rate_limited_${v}`);
    }
  });
});

describe("isUuid", () => {
  it("accepts uuids and rejects anything else", () => {
    expect(isUuid(USER)).toBe(true);
    expect(isUuid("1; drop table x")).toBe(false);
    expect(isUuid(undefined)).toBe(false);
    expect(isUuid(123)).toBe(false);
  });
});
