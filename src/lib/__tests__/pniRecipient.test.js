import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PAYER_CANONICAL } from "@/lib/payerCanonical";
import {
  PNI_RECIPIENT_CANONICALS,
  isValidEmail,
  emailState,
  profileEmail,
  isPniRecipientProfile,
  pickPniRecipientProfile,
  resolvePniRecipient,
  pniRecipientStatus,
  pniRowRecipientStatus,
} from "@/lib/pniRecipient";

// One alias per canonical the app knows, so "every other payer" is literal.
const ALIASES = Object.entries(PAYER_CANONICAL).map(([key, canonical]) => ({ id: `alias-${key}`, canonical }));
const aliasId = (canonical) => ALIASES.find((a) => a.canonical === canonical).id;
const PP_FULL = aliasId("private_pay_full_private_pay");
const PP_PORTION = aliasId("private_pay");
const NON_PRIVATE_PAY = ALIASES.filter((a) => !PNI_RECIPIENT_CANONICALS.includes(a.canonical));

let seq = 0;
const prof = (over) => ({
  id: `p-${String(++seq).padStart(4, "0")}`,
  status: "active",
  payer_alias_id: PP_FULL,
  is_primary: false,
  created_at: "2026-06-03T10:00:00.000000+00:00",
  billing_contact_email: null,
  payer_email: null,
  ...over,
});

describe("THE RULE: only an active private-pay billing profile, never any other payer", () => {
  it("the allowed payer canonicals are exactly private_pay and private_pay_full_private_pay", () => {
    expect([...PNI_RECIPIENT_CANONICALS].sort()).toEqual(["private_pay", "private_pay_full_private_pay"]);
  });

  it("covers MasterCare, charity subsidy, Kaiser, ILS, CalAIM, ASC and Alta by name", () => {
    const names = NON_PRIVATE_PAY.map((a) => a.canonical);
    for (const c of ["mastercare_long_term", "mastercare_recuperative", "charity_subsidy", "kaiser", "ils", "calaim", "asc", "alta"]) {
      expect(names).toContain(c);
    }
  });

  it.each(NON_PRIVATE_PAY.map((a) => [a.canonical, a.id]))(
    "a %s profile with a valid email is never a recipient, even when it is the only profile",
    (_canonical, id) => {
      const other = prof({ payer_alias_id: id, is_primary: true, billing_contact_email: "payer@example.com", payer_email: "p2@example.com" });
      expect(isPniRecipientProfile(other, ALIASES)).toBe(false);
      const r = resolvePniRecipient([other], ALIASES);
      expect(r.profile).toBe(null);
      expect(r.email).toBe(null);
    },
  );

  it("an unknown or missing payer alias is never a recipient", () => {
    expect(isPniRecipientProfile(prof({ payer_alias_id: "no-such-alias", billing_contact_email: "x@example.com" }), ALIASES)).toBe(false);
    expect(isPniRecipientProfile(prof({ payer_alias_id: null, billing_contact_email: "x@example.com" }), ALIASES)).toBe(false);
  });

  it("an inactive private-pay profile is never a recipient", () => {
    const inactive = prof({ status: "inactive", billing_contact_email: "old@example.com" });
    expect(resolvePniRecipient([inactive], ALIASES).hasProfile).toBe(false);
  });
});

describe("Troy's required cases", () => {
  it("(1) MasterCare profile HAS an email, private-pay profile has NONE → shows \"No email\", never the MasterCare address", () => {
    const mc = prof({ payer_alias_id: aliasId("mastercare_long_term"), is_primary: true, billing_contact_email: "mastercare@example.com", payer_email: "mc2@example.com" });
    const pp = prof({ payer_alias_id: PP_PORTION, is_primary: false });
    const r = resolvePniRecipient([mc, pp], ALIASES);
    expect(r.profile).toBe(pp);
    expect(r.email).toBe(null);
    const s = pniRecipientStatus(r);
    expect(s.state).toBe("missing");
    expect(s.label).toBe("No email");
    expect(JSON.stringify({ r, s })).not.toMatch(/mastercare@example\.com|mc2@example\.com/);
    // Same on the report side (get_pni_outstanding row).
    expect(pniRowRecipientStatus({ has_private_pay_profile: true, recipient_email: null }).label).toBe("No email");
  });

  it("(2) no private-pay profile (only MasterCare / charity / Kaiser, all with emails) → \"Not sent — no billing profile\"", () => {
    const profiles = [
      prof({ payer_alias_id: aliasId("mastercare_long_term"), is_primary: true, billing_contact_email: "mc@example.com" }),
      prof({ payer_alias_id: aliasId("charity_subsidy"), billing_contact_email: "charity@example.com" }),
      prof({ payer_alias_id: aliasId("kaiser"), billing_contact_email: "kaiser@example.com" }),
    ];
    const r = resolvePniRecipient(profiles, ALIASES);
    expect(r.hasProfile).toBe(false);
    expect(r.email).toBe(null);
    const s = pniRecipientStatus(r);
    expect(s.state).toBe("no_profile");
    expect(s.label).toBe("Not sent — no billing profile");
    expect(s.email).toBe(null);
    // Report side: the row carries has_private_pay_profile=false.
    expect(pniRowRecipientStatus({ has_private_pay_profile: false, recipient_email: null }).label).toBe("Not sent — no billing profile");
  });

  it("(3) two private-pay profiles → the one with a valid email wins over a primary without one (Jack L. shape)", () => {
    const primaryNoEmail = prof({ payer_alias_id: PP_FULL, is_primary: true, created_at: "2026-06-01T00:00:00+00:00" });
    const otherValid = prof({ payer_alias_id: PP_PORTION, is_primary: false, created_at: "2026-06-03T00:00:00+00:00", billing_contact_email: "family@example.com" });
    expect(resolvePniRecipient([primaryNoEmail, otherValid], ALIASES).email).toBe("family@example.com");
    expect(resolvePniRecipient([otherValid, primaryNoEmail], ALIASES).email).toBe("family@example.com");
  });

  it("(3) …and a valid email beats non-email text on a primary profile", () => {
    const primaryText = prof({ is_primary: true, billing_contact_email: "call the son" });
    const valid = prof({ payer_alias_id: PP_PORTION, billing_contact_email: "son@example.com" });
    expect(resolvePniRecipient([primaryText, valid], ALIASES).email).toBe("son@example.com");
  });

  it("(3) both valid → primary first (Christie H. shape)", () => {
    const older = prof({ payer_alias_id: PP_PORTION, created_at: "2026-06-01T00:00:00+00:00", billing_contact_email: "older@example.com" });
    const primary = prof({ is_primary: true, created_at: "2026-06-03T00:00:00+00:00", billing_contact_email: "primary@example.com" });
    expect(resolvePniRecipient([older, primary], ALIASES).email).toBe("primary@example.com");
  });

  it("(3) both valid, both primary → oldest (Pamela P. shape), whatever the input order", () => {
    const a = prof({ is_primary: true, created_at: "2026-06-03T18:00:00.123456+00:00", billing_contact_email: "older@example.com" });
    const b = prof({ payer_alias_id: PP_PORTION, is_primary: true, created_at: "2026-07-27T18:00:00.000001+00:00", billing_contact_email: "newer@example.com" });
    expect(resolvePniRecipient([b, a], ALIASES).email).toBe("older@example.com");
    expect(resolvePniRecipient([a, b], ALIASES).email).toBe("older@example.com");
  });
});

describe("ordering details (mirror Postgres)", () => {
  it("same millisecond: microseconds decide, then id", () => {
    const a = prof({ id: "bbb", created_at: "2026-06-03T18:00:00.123401+00:00", billing_contact_email: "a@example.com" });
    const b = prof({ id: "aaa", created_at: "2026-06-03T18:00:00.123499+00:00", billing_contact_email: "b@example.com" });
    expect(resolvePniRecipient([b, a], ALIASES).email).toBe("a@example.com");
    const c = prof({ id: "aaa", created_at: a.created_at, billing_contact_email: "c@example.com" });
    expect(resolvePniRecipient([a, c], ALIASES).email).toBe("c@example.com");
  });

  it("missing created_at sorts last", () => {
    const noDate = prof({ created_at: null, billing_contact_email: "nodate@example.com" });
    const dated = prof({ billing_contact_email: "dated@example.com" });
    expect(resolvePniRecipient([noDate, dated], ALIASES).email).toBe("dated@example.com");
  });

  it("no valid email anywhere → falls to primary-then-oldest and shows what is there", () => {
    const text = prof({ is_primary: true, billing_contact_email: "call the son" });
    const blank = prof({ payer_alias_id: PP_PORTION, created_at: "2026-01-01T00:00:00+00:00" });
    const r = resolvePniRecipient([blank, text], ALIASES);
    expect(r.email).toBe("call the son");
    expect(pniRecipientStatus(r)).toEqual({ state: "invalid", label: "Invalid email", email: "call the son" });
  });
});

describe("isValidEmail / emailState / profileEmail / status labels", () => {
  it("accepts real addresses, trimmed", () => {
    expect(isValidEmail("Payee@helping-hearts.org")).toBe(true);
    expect(isValidEmail("  soteria_Riester95050@yahoo.com ")).toBe(true);
    expect(isValidEmail("o'brien+pni@example.co")).toBe(true);
  });
  it("rejects blank and non-email text", () => {
    for (const v of ["", null, undefined, "abcdefgh", "Call the son - mailing addr below", "a@b", "two@words here.com"]) {
      expect(isValidEmail(v)).toBe(false);
    }
  });
  it("emailState", () => {
    expect(emailState("  ")).toBe("missing");
    expect(emailState("abcdefgh")).toBe("invalid");
    expect(emailState("x@example.com")).toBe("ok");
  });
  it("profileEmail: billing_contact_email first, then payer_email, blank is missing", () => {
    expect(profileEmail({ billing_contact_email: "c@x.com", payer_email: "p@x.com" })).toBe("c@x.com");
    expect(profileEmail({ billing_contact_email: "  ", payer_email: " p@x.com " })).toBe("p@x.com");
    expect(profileEmail({ billing_contact_email: "", payer_email: "" })).toBe(null);
  });
  it("a report row from before the column existed is not called 'no billing profile'", () => {
    expect(pniRowRecipientStatus({ recipient_email: "x@example.com" }).state).toBe("ok");
    expect(pniRowRecipientStatus({ recipient_email: null }).state).toBe("missing");
  });
});

// The SQL twin lives in PR 1's migration. When that file is present (PR 1
// merged, or checked out alongside), pin the SQL to the same rule.
const migDir = join(__dirname, "..", "..", "..", "supabase", "migrations");
const migFiles = readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
const latestDefining = (re) => {
  const hits = migFiles.filter((f) => re.test(readFileSync(join(migDir, f), "utf8")));
  return hits.length ? readFileSync(join(migDir, hits[hits.length - 1]), "utf8") : null;
};
const recipientSql = latestDefining(/create\s+or\s+replace\s+function\s+public\.pni_recipient_email\s*\(/i);

describe.skipIf(!recipientSql)("SQL twin (public.pni_recipient_email) — same rule", () => {
  const sql = (recipientSql || "").replace(/\s+/g, " ").toLowerCase();
  it("filters to active private-pay profiles only", () => {
    expect(sql).toContain("bp.status = 'active'");
    expect(sql).toContain("lower(pa.canonical) in ('private_pay', 'private_pay_full_private_pay')");
  });
  it("orders valid email first, then primary, then oldest, then id", () => {
    expect(sql).toContain("order by public.pni_is_valid_email(e.email) desc, (bp.is_primary is true) desc, bp.created_at, bp.id");
  });
  it("uses the same email pattern as isValidEmail", () => {
    expect(recipientSql).toContain("'^[A-Z0-9._%+''-]+@[A-Z0-9.-]+\\.[A-Z]{2,}$'");
  });
});
