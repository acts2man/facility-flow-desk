import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  isValidEmail,
  emailState,
  profileEmail,
  pickPniRecipientProfile,
  resolvePniRecipient,
} from "@/lib/pniRecipient";

const FULL = { id: "a-full", canonical: "private_pay_full_private_pay" };
const PORTION = { id: "a-portion", canonical: "private_pay" };
const MC = { id: "a-mc", canonical: "mastercare_long_term" };
const ALIASES = [FULL, PORTION, MC];

const prof = (over) => ({
  id: "p-" + Math.random().toString(16).slice(2),
  status: "active",
  payer_alias_id: FULL.id,
  is_primary: false,
  created_at: "2026-06-03T10:00:00.000000+00:00",
  billing_contact_email: null,
  payer_email: null,
  ...over,
});

describe("isValidEmail / emailState", () => {
  it("accepts real addresses, trimmed", () => {
    expect(isValidEmail("Payee@helping-hearts.org")).toBe(true);
    expect(isValidEmail("  soteria_Riester95050@yahoo.com ")).toBe(true);
    expect(isValidEmail("o'brien+pni@example.co")).toBe(true);
  });
  it("rejects blank and non-email text (the two live shapes seen 2026-10-16)", () => {
    expect(isValidEmail("")).toBe(false);
    expect(isValidEmail(null)).toBe(false);
    expect(isValidEmail("abcdefgh")).toBe(false); // 8 characters, no @
    expect(isValidEmail("Call the son - mailing addr below")).toBe(false);
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("two@words here.com")).toBe(false);
  });
  it("labels missing / invalid / ok", () => {
    expect(emailState("  ")).toBe("missing");
    expect(emailState(undefined)).toBe("missing");
    expect(emailState("abcdefgh")).toBe("invalid");
    expect(emailState("x@example.com")).toBe("ok");
  });
});

describe("profileEmail", () => {
  it("billing_contact_email first, then payer_email, blank counts as missing", () => {
    expect(profileEmail({ billing_contact_email: "c@x.com", payer_email: "p@x.com" })).toBe("c@x.com");
    expect(profileEmail({ billing_contact_email: "  ", payer_email: " p@x.com " })).toBe("p@x.com");
    expect(profileEmail({ billing_contact_email: "", payer_email: "" })).toBe(null);
    expect(profileEmail(null)).toBe(null);
  });
});

describe("pickPniRecipientProfile — primary first, then oldest, then id", () => {
  it("ignores inactive and non-private-pay profiles", () => {
    const mc = prof({ payer_alias_id: MC.id, is_primary: true, billing_contact_email: "mc@x.com" });
    const inactive = prof({ status: "inactive", is_primary: true, billing_contact_email: "old@x.com" });
    const pp = prof({ billing_contact_email: "pp@x.com" });
    expect(pickPniRecipientProfile([mc, inactive, pp], ALIASES)).toBe(pp);
    expect(pickPniRecipientProfile([mc, inactive], ALIASES)).toBe(null);
    expect(pickPniRecipientProfile(null, ALIASES)).toBe(null);
  });

  it("primary beats older (Christie H. shape)", () => {
    const older = prof({ payer_alias_id: PORTION.id, created_at: "2026-06-01T00:00:00+00:00", billing_contact_email: "older@x.com" });
    const primary = prof({ is_primary: true, created_at: "2026-06-03T00:00:00+00:00", billing_contact_email: "primary@x.com" });
    expect(resolvePniRecipient([older, primary], ALIASES).email).toBe("primary@x.com");
  });

  it("a primary profile with NO email still wins (Jack L. shape) — no fallback to the other profile", () => {
    const primaryNoEmail = prof({ is_primary: true, billing_contact_email: null, payer_email: null });
    const other = prof({ payer_alias_id: PORTION.id, billing_contact_email: "other@x.com" });
    const r = resolvePniRecipient([other, primaryNoEmail], ALIASES);
    expect(r.profile).toBe(primaryNoEmail);
    expect(r.email).toBe(null);
  });

  it("two primaries: oldest wins (Pamela P. shape), regardless of input order", () => {
    const a = prof({ is_primary: true, created_at: "2026-06-03T18:00:00.123456+00:00", billing_contact_email: "older@x.com" });
    const b = prof({ is_primary: true, created_at: "2026-07-27T18:00:00.000001+00:00", billing_contact_email: "newer@x.com" });
    expect(resolvePniRecipient([b, a], ALIASES).email).toBe("older@x.com");
    expect(resolvePniRecipient([a, b], ALIASES).email).toBe("older@x.com");
  });

  it("same millisecond: microseconds decide, then id", () => {
    const a = prof({ id: "bbb", created_at: "2026-06-03T18:00:00.123401+00:00", billing_contact_email: "a@x.com" });
    const b = prof({ id: "aaa", created_at: "2026-06-03T18:00:00.123499+00:00", billing_contact_email: "b@x.com" });
    expect(resolvePniRecipient([b, a], ALIASES).email).toBe("a@x.com");
    const c = prof({ id: "aaa", created_at: a.created_at, billing_contact_email: "c@x.com" });
    expect(resolvePniRecipient([a, c], ALIASES).email).toBe("c@x.com");
  });

  it("missing created_at sorts last, like Postgres NULLs ascending", () => {
    const noDate = prof({ created_at: null, billing_contact_email: "nodate@x.com" });
    const dated = prof({ billing_contact_email: "dated@x.com" });
    expect(resolvePniRecipient([noDate, dated], ALIASES).email).toBe("dated@x.com");
  });
});

describe("SQL twin — public.pni_recipient_email uses the same rule", () => {
  const dir = join(__dirname, "..", "..", "..", "supabase", "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const defining = files.filter((f) =>
    /create\s+or\s+replace\s+function\s+public\.pni_recipient_email\s*\(/i.test(readFileSync(join(dir, f), "utf8")),
  );

  it("a migration defines it", () => {
    expect(defining.length).toBeGreaterThan(0);
  });

  it("latest definition: active, private-pay canonicals, primary-then-oldest-then-id, contact-then-payer email", () => {
    const sql = readFileSync(join(dir, defining[defining.length - 1]), "utf8").replace(/\s+/g, " ").toLowerCase();
    expect(sql).toContain("bp.status = 'active'");
    expect(sql).toContain("lower(pa.canonical) in ('private_pay', 'private_pay_full_private_pay')");
    expect(sql).toContain("order by (bp.is_primary is true) desc, bp.created_at, bp.id");
    expect(sql).toContain("coalesce(nullif(btrim(bp.billing_contact_email), ''), bp.payer_email)");
  });

  it("get_pni_outstanding.recipient_email reads it, not resident.responsible_party_email", () => {
    const outstanding = files.filter((f) =>
      /create\s+or\s+replace\s+function\s+public\.get_pni_outstanding\s*\(/i.test(readFileSync(join(dir, f), "utf8")),
    );
    const sql = readFileSync(join(dir, outstanding[outstanding.length - 1]), "utf8");
    expect(sql).toMatch(/public\.pni_recipient_email\(r\.id\)/);
    expect(sql).not.toMatch(/^\s*r\.responsible_party_email,\s*$/m);
  });
});
