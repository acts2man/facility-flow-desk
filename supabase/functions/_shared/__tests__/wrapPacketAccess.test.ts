// The pure pieces behind submit-wrap-packet's gate: wrapPacketAccess.ts (who) and wrapPacketGuards.ts (where it may
// email, what it may fetch). The real handler is exercised end to end in submitWrapPacket.handler.test.ts; the role list
// is checked against permissions.js in src/lib/__tests__/wrapPacketAccessMirror.test.js.
import { describe, it, expect } from "vitest";
import {
  authorizeWrapPacketCaller, resolveRole, WRAP_PACKET_ROLES, type UserClient,
} from "../wrapPacketAccess.ts";
import {
  approvedRecipient, isOwnSignedUrl, isRecipientAllowed, ownStorageHost, parseOwnStorageObject, WRAP_PACKET_BUCKETS,
} from "../wrapPacketGuards.ts";

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (p: Record<string, unknown>) => `${b64({ alg: "HS256" })}.${b64(p)}.sig`;
const USER_TOKEN = jwt({ role: "authenticated", sub: "u1" });
const ANON = jwt({ role: "anon" });

type Opts = {
  user?: { id: string; banned_until?: string | null } | null;
  authError?: boolean;
  profile?: any;
  profileError?: boolean;
  rows?: any;
  rowsError?: boolean;
  throwOn?: "getUser" | "profile" | "rows" | "client";
};
function clientFor(o: Opts): (t: string) => UserClient {
  return () => {
    if (o.throwOn === "client") throw new Error("no anon key");
    return {
      auth: {
        getUser: async () => {
          if (o.throwOn === "getUser") throw new Error("boom");
          return o.authError ? { data: { user: null }, error: { message: "bad" } } : { data: { user: o.user === undefined ? { id: "u1" } : o.user }, error: null };
        },
      },
      from: (table: string) => {
        const q: any = {
          select: () => q, eq: () => q,
          maybeSingle: async () => {
            if (o.throwOn === "profile") throw new Error("boom");
            return o.profileError ? { data: null, error: { message: "x" } } : { data: o.profile === undefined ? { id: "u1", email: "a@x.com", role: "user", is_active: true } : o.profile, error: null };
          },
          then: (res: any, rej: any) => Promise.resolve().then(() => {
            if (table !== "functional_assignment") return { data: [], error: null };
            if (o.throwOn === "rows") throw new Error("boom");
            return o.rowsError ? { data: null, error: { message: "x" } } : { data: o.rows === undefined ? [{ assigned_role: "executive_director" }] : o.rows, error: null };
          }).then(res, rej),
        };
        return q;
      },
    };
  };
}
const go = (o: Opts, authHeader: string | null = `Bearer ${USER_TOKEN}`, nowMs?: number) =>
  authorizeWrapPacketCaller({ authHeader, userClientFor: clientFor(o), nowMs });

describe("authorizeWrapPacketCaller", () => {
  it("allows an active, un-banned login whose role is on the list, and returns who it is", async () => {
    expect(await go({})).toEqual({ ok: true, userId: "u1", email: "a@x.com", role: "executive_director" });
  });
  it("refuses with a reason for each way in", async () => {
    const cases: [string, Opts, string | null, string][] = [
      ["no header", {}, null, "no_credentials"],
      ["not a Bearer header", {}, "Basic abc", "no_credentials"],
      ["the anon key", {}, `Bearer ${ANON}`, "not_a_user_token"],
      ["a publishable key", {}, "Bearer sb_publishable_x", "not_a_user_token"],
      ["a secret key", {}, "Bearer sb_secret_x", "not_a_user_token"],
      ["garbage", {}, "Bearer abc", "not_a_user_token"],
      ["no anon key configured", { throwOn: "client" }, `Bearer ${USER_TOKEN}`, "client_failed"],
      ["auth rejects the token", { authError: true }, `Bearer ${USER_TOKEN}`, "invalid_token"],
      ["auth returns no user", { user: null }, `Bearer ${USER_TOKEN}`, "invalid_token"],
      ["auth throws", { throwOn: "getUser" }, `Bearer ${USER_TOKEN}`, "invalid_token"],
      ["banned", { user: { id: "u1", banned_until: "2999-01-01T00:00:00Z" } }, `Bearer ${USER_TOKEN}`, "user_banned"],
      ["unreadable ban date", { user: { id: "u1", banned_until: "??" } }, `Bearer ${USER_TOKEN}`, "user_banned"],
      ["no profile", { profile: null }, `Bearer ${USER_TOKEN}`, "no_profile"],
      ["profile read errors", { profileError: true }, `Bearer ${USER_TOKEN}`, "no_profile"],
      ["profile read throws", { throwOn: "profile" }, `Bearer ${USER_TOKEN}`, "no_profile"],
      ["inactive", { profile: { id: "u1", email: "a@x.com", role: "user", is_active: false } }, `Bearer ${USER_TOKEN}`, "profile_inactive"],
      ["is_active missing", { profile: { id: "u1", email: "a@x.com", role: "user" } }, `Bearer ${USER_TOKEN}`, "profile_inactive"],
      ["is_active truthy but not true", { profile: { id: "u1", email: "a@x.com", role: "user", is_active: "yes" } }, `Bearer ${USER_TOKEN}`, "profile_inactive"],
      ["no email on the profile", { profile: { id: "u1", role: "user", is_active: true } }, `Bearer ${USER_TOKEN}`, "no_profile"],
      ["role lookup errors", { rowsError: true }, `Bearer ${USER_TOKEN}`, "assignment_lookup_failed"],
      ["role lookup throws", { throwOn: "rows" }, `Bearer ${USER_TOKEN}`, "assignment_lookup_failed"],
      ["role lookup returns a non-list", { rows: null }, `Bearer ${USER_TOKEN}`, "assignment_lookup_failed"],
      ["two role rows", { rows: [{ assigned_role: "executive_director" }, { assigned_role: "executive_director" }] }, `Bearer ${USER_TOKEN}`, "ambiguous_assignment"],
      ["no role row, not a platform admin", { rows: [] }, `Bearer ${USER_TOKEN}`, "no_role"],
      ["a blank role", { rows: [{ assigned_role: "  " }] }, `Bearer ${USER_TOKEN}`, "no_role"],
      ["a role off the list", { rows: [{ assigned_role: "placement_agent" }] }, `Bearer ${USER_TOKEN}`, "role_not_allowed"],
    ];
    for (const [label, o, header, reason] of cases) expect([label, await go(o, header)]).toEqual([label, { ok: false, reason }]);
  });
  it("a ban in the past no longer blocks; one in the future does, relative to the clock passed in", async () => {
    const user = { id: "u1", banned_until: "2026-06-01T00:00:00Z" };
    expect((await go({ user }, `Bearer ${USER_TOKEN}`, Date.parse("2026-07-01T00:00:00Z"))).ok).toBe(true);
    expect((await go({ user }, `Bearer ${USER_TOKEN}`, Date.parse("2026-05-01T00:00:00Z"))).ok).toBe(false);
  });
  it("a platform admin with no role row is allowed (app_manager); one whose real role is off the list is not", async () => {
    const admin = { id: "u1", email: "a@x.com", role: "admin", is_active: true };
    expect((await go({ profile: admin, rows: [] })).ok).toBe(true);
    expect((await go({ profile: admin, rows: [{ assigned_role: "placement_agent" }] })).ok).toBe(false);
  });
  it("compliance_manager (Team Lead) is refused, by primary role, even as a platform admin", async () => {
    expect(WRAP_PACKET_ROLES).not.toContain("compliance_manager");
    expect(await go({ rows: [{ assigned_role: "compliance_manager" }] })).toEqual({ ok: false, reason: "role_not_allowed" });
    const admin = { id: "u1", email: "a@x.com", role: "admin", is_active: true };
    expect(await go({ profile: admin, rows: [{ assigned_role: "compliance_manager" }] })).toEqual({ ok: false, reason: "role_not_allowed" });
  });
  it("legacy role names are normalised before the list is consulted", async () => {
    for (const r of ["care_home_admin", "care_home_director", "care_home_staff"]) expect((await go({ rows: [{ assigned_role: r }] })).ok).toBe(false);
  });
  it("every role on the list is allowed and every one off it is refused", async () => {
    for (const r of WRAP_PACKET_ROLES) expect((await go({ rows: [{ assigned_role: r }] })).ok).toBe(true);
    for (const r of ["compliance_manager", "placement_agent", "it_department", "caregiver", "home_admin", "home_director", "made_up", "operations"]) {
      expect((await go({ rows: [{ assigned_role: r }] })).ok).toBe(false);
    }
  });
});

describe("resolveRole", () => {
  it("matches AuthContext", () => {
    expect(resolveRole("user", "executive_director")).toBe("executive_director");
    expect(resolveRole("admin", "executive_director")).toBe("executive_director");
    expect(resolveRole("admin", null)).toBe("app_manager");
    expect(resolveRole("admin", "")).toBe("app_manager");
    expect(resolveRole("user", null)).toBe(null);
    expect(resolveRole(null, undefined)).toBe(null);
    expect(resolveRole("user", 5 as any)).toBe(null);
  });
});

describe("isRecipientAllowed", () => {
  const ALIAS = "notification@mastercareplan.com";
  const OWNER = "Nina@Example.com";
  it("accepts exactly the alias address or the caller's own address, ignoring case and outer spaces", () => {
    expect(isRecipientAllowed(ALIAS, ALIAS, OWNER)).toBe(true);
    expect(isRecipientAllowed(" NOTIFICATION@MasterCarePlan.com ", ALIAS, OWNER)).toBe(true);
    expect(isRecipientAllowed("nina@example.com", ALIAS, OWNER)).toBe(true);
  });
  it("refuses everything else", () => {
    for (const r of [
      "", "   ", null, undefined, 5, "a@b.co", "x" + ALIAS, ALIAS + ".evil.com", "evil.com@" + ALIAS, `${ALIAS},a@b.co`,
      `${ALIAS};a@b.co`, `${ALIAS} a@b.co`, `Name <${ALIAS}>`, `"${ALIAS}"`, `${ALIAS}\n`.replace("\n", "\nBcc: a@b.co"),
      "@mastercareplan.com", "notification@", "someone@mastercareplan.com",
    ]) expect([r, isRecipientAllowed(r, ALIAS, OWNER)]).toEqual([r, false]);
  });
  it("with nothing on file and no caller email, nothing is accepted (an empty string never matches an empty string)", () => {
    expect(isRecipientAllowed("a@b.co", "", "")).toBe(false);
    expect(isRecipientAllowed("", "", "")).toBe(false);
    expect(isRecipientAllowed("a@b.co", null, undefined)).toBe(false);
  });
});

describe("approvedRecipient (what is actually mailed)", () => {
  const ALIAS = "notification@mastercareplan.com";
  it("returns the CANONICAL stored address, never the typed spelling", () => {
    expect(approvedRecipient(" NOTIFICATION@MasterCarePlan.com ", ALIAS, "Nina@Example.com")).toBe(ALIAS);
    expect(approvedRecipient("nina@example.com", ALIAS, " Nina@Example.com ")).toBe("Nina@Example.com");
    expect(approvedRecipient("Notification@x.com", " Notification@X.com ", "")).toBe("Notification@X.com");
  });
  it("folds ASCII letters only: a Unicode look-alike for k, i, s, ... is not the same address", () => {
    const alias = "kim@mastercareplan.com";
    for (const typed of ["\u212Aim@mastercareplan.com", "k\u0131m@mastercareplan.com", "\uFF4Bim@mastercareplan.com", "kim@mastercareplan.com\u200b"]) {
      expect([typed, approvedRecipient(typed, alias, "")]).toEqual([typed, null]);
      expect(isRecipientAllowed(typed, alias, "")).toBe(false);
    }
    expect(approvedRecipient("KIM@MASTERCAREPLAN.COM", alias, "")).toBe(alias);
  });
  it("is null for anything not exactly one allowed address", () => {
    for (const r of ["", null, undefined, 5, "a@b.co", `${ALIAS},a@b.co`, `Name <${ALIAS}>`]) expect(approvedRecipient(r, ALIAS, "x@y.co")).toBe(null);
    expect(approvedRecipient("a@b.co", "", "")).toBe(null);
  });
});

describe("parseOwnStorageObject / isOwnSignedUrl / ownStorageHost", () => {
  const HOST = "own.supabase.co";
  const u = (p: string, host = HOST, scheme = "https") => `${scheme}://${host}/storage/v1/object/${p}`;
  it("reads the three Storage URL shapes on our own host, in the wrap-packet buckets, decoding the path", () => {
    expect(parseOwnStorageObject(u("public/resident-documents/a/b.pdf"), HOST)).toEqual({ bucket: "resident-documents", path: "a/b.pdf" });
    expect(parseOwnStorageObject(u("sign/discharge-paperwork/a%20b/c%281%29.pdf?token=t"), HOST)).toEqual({ bucket: "discharge-paperwork", path: "a b/c(1).pdf" });
    expect(parseOwnStorageObject(u("authenticated/resident-documents/x.pdf"), HOST)).toEqual({ bucket: "resident-documents", path: "x.pdf" });
    expect(parseOwnStorageObject(u("resident-documents/x.pdf"), HOST)).toEqual({ bucket: "resident-documents", path: "x.pdf" });
  });
  it("refuses everything else", () => {
    for (const v of [
      u("public/resident-documents/x.pdf", "evil.example"),
      u("public/resident-documents/x.pdf", "own.supabase.co.evil.example"),
      "https://own.supabase.co@evil.example/storage/v1/object/public/resident-documents/x.pdf",
      u("public/resident-documents/x.pdf", HOST, "http"),
      u("public/billing-documents/x.pdf"), u("public/legal-documents/x.pdf"),
      u("public/resident-documents"), u("public/resident-documents/"), u("public//x.pdf"),
      "https://own.supabase.co/x.pdf", "https://own.supabase.co/storage/v1/object/", "https://evil.example/?u=https://own.supabase.co/storage/v1/object/public/resident-documents/x.pdf",
      "resident-documents/x.pdf", "", "not a url", null, undefined, 5, u("public/resident-documents/%E0%A4%A.pdf"),
    ]) expect([v, parseOwnStorageObject(v as any, HOST)]).toEqual([v, null]);
    expect(parseOwnStorageObject(u("public/resident-documents/x.pdf"), "")).toBe(null);
  });
  it("the bucket list is the two buckets live wrap-packet documents are in", () => {
    expect([...WRAP_PACKET_BUCKETS]).toEqual(["resident-documents", "discharge-paperwork"]);
  });
  it("a signed link must be https, on our host, under /storage/v1/object/sign/", () => {
    expect(isOwnSignedUrl(u("sign/resident-documents/x.pdf?token=t"), HOST)).toBe(true);
    for (const v of [u("public/resident-documents/x.pdf"), u("sign/a/b", "evil.example"), u("sign/a/b", HOST, "http"), "", "x", null, 5]) {
      expect([v, isOwnSignedUrl(v as any, HOST)]).toEqual([v, false]);
    }
    expect(isOwnSignedUrl(u("sign/a/b"), "")).toBe(false);
  });
  it("ownStorageHost reads the project host and fails to empty", () => {
    expect(ownStorageHost("https://ntkmjjfjlipdqxkykrtw.supabase.co")).toBe("ntkmjjfjlipdqxkykrtw.supabase.co");
    expect(ownStorageHost("https://own.supabase.co/")).toBe("own.supabase.co");
    expect(ownStorageHost("")).toBe("");
    expect(ownStorageHost(undefined)).toBe("");
    expect(ownStorageHost("nonsense")).toBe("");
  });
});
