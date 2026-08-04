import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { STATUS, REASON_VALUES, SCOPE } from "@/lib/unavailability";

// ============================================================================
// The caregiver half of this feature lives in an edge function we cannot import
// (Deno, npm: specifiers) and deliberately do NOT deploy from CI. It is also
// where the feature has failed twice — PR #537 resolved the caregiver by CRM
// session email (caregivers have no login, so it could never fire), and PR #542
// wrote values two live CHECK constraints reject (so no row could ever land).
//
// So this suite reads the function's SOURCE and asserts the contract that
// actually matters. It is a guard against regressing the exact defects that
// kept public.time_off empty, plus the vocabulary rule.
// ============================================================================
const portalSrc = readFileSync(
  resolve(__dirname, "../../../supabase/functions/timesheet-portal/index.ts"),
  "utf8",
);
const emailSrc = readFileSync(
  resolve(__dirname, "../../../supabase/functions/_shared/caregiverEmails.ts"),
  "utf8",
);

// Everything outside a // line comment or a /* block */ — i.e. the code and the
// strings a caregiver can actually see. Comments explaining which words are
// banned obviously have to name them.
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
const portalCode = stripComments(portalSrc);
const emailCode = stripComments(emailSrc);

describe("timesheet-portal — the two token-scoped unavailability actions exist", () => {
  it("exposes list_unavailability and submit_unavailability", () => {
    expect(portalCode).toContain('action === "list_unavailability"');
    expect(portalCode).toContain('action === "submit_unavailability"');
  });

  it("no longer exposes PR #542's time-off-worded actions", () => {
    expect(portalCode).not.toContain("list_time_off");
    expect(portalCode).not.toContain("request_time_off");
  });
});

describe("identity comes from the token alone — never a login or an email lookup", () => {
  it("both actions scope strictly to the token's staff_id", () => {
    // Every time_off query in the function filters on link.staff_id.
    const staffScoped = portalCode.match(/\.eq\("staff_id", link\.staff_id\)/g) || [];
    expect(staffScoped.length).toBeGreaterThanOrEqual(3); // list + 2 rate-limit counts
    expect(portalCode).toContain("staff_id: link.staff_id"); // the insert
  });

  it("never resolves a caregiver by contact_email — the PR #537 defect", () => {
    expect(portalCode).not.toMatch(/eq\(\s*["']contact_email["']/);
    expect(portalCode).not.toMatch(/auth\.getUser\(/);
  });
});

// Just the submit_unavailability handler. Scoping matters: the surrounding
// function legitimately writes status:"pending" on a TIMECARD, which is an
// unrelated column on an unrelated table.
// The terminator must be CODE, not a comment — stripComments has already
// removed every comment, so anchoring on one would silently slice to the end of
// the file and make the assertions below meaningless.
const submitHandler = (() => {
  const start = portalCode.indexOf('action === "submit_unavailability"');
  const end = portalCode.indexOf("const { data: card }", start);
  if (start < 0 || end < 0) throw new Error("submit_unavailability handler not found");
  return portalCode.slice(start, end);
})();

describe("the insert satisfies the live CHECK constraints (why nothing ever landed)", () => {
  it("writes the Submitted status code the constraint allows, not 'pending'", () => {
    expect(portalCode).toContain('const STATUS_SUBMITTED = "requested"');
    expect(STATUS.SUBMITTED).toBe("requested");
    expect(submitHandler).toContain("status: STATUS_SUBMITTED");
    expect(submitHandler).not.toContain('status: "pending"');
  });

  it("writes a legal duration into scope — never a leave category", () => {
    expect(portalCode).toContain('const SCOPE_SINGLE_DAY = "today"');
    expect(portalCode).toContain('const SCOPE_RANGE = "range"');
    expect(SCOPE.SINGLE_DAY).toBe("today");
    expect(SCOPE.RANGE).toBe("range");
    ["vacation", "sick", "bereavement", "jury_duty", "unpaid"].forEach((c) => {
      expect(portalCode, `scope '${c}' violates chk_scope`).not.toContain(`"${c}"`);
    });
  });

  it("offers exactly the five reasons the CRM knows about", () => {
    const listed = portalCode.match(/const UNAVAILABLE_REASONS = \[(.*?)\]/s)?.[1] ?? "";
    REASON_VALUES.forEach((v) => expect(listed).toContain(`"${v}"`));
  });

  it("stamps the caregiver-link provenance and no user account", () => {
    expect(portalCode).toContain('requested_via: "caregiver_link"');
    expect(portalCode).toContain("created_by: null");
    expect(portalCode).toContain("submit_ip: ip");
  });

  it("keeps PR #542's rate limits (3/min, 20 outstanding)", () => {
    expect(portalCode).toContain("RATE_WINDOW_MS = 60_000");
    expect(portalCode).toContain("RATE_MAX_IN_WINDOW = 3");
    expect(portalCode).toContain("MAX_OPEN_SUBMITTED = 20");
  });
});

describe("notice period is measured and reported, NEVER enforced", () => {
  it("computes the notice against the Pacific date, not a UTC ISO slice", () => {
    expect(portalCode).toContain("const noticeDays = daysBetween(todayLA(), startsOn)");
    expect(portalCode).toContain("America/Los_Angeles");
    expect(portalCode).not.toMatch(/toISOString\(\)\.slice\(0,\s*10\)/);
    expect(portalCode).not.toMatch(/toISOString\(\)\.split\(["']T["']\)/);
  });

  it("reports short notice back to the caller", () => {
    expect(portalCode).toContain("short_notice: shortNotice");
    expect(portalCode).toContain("notice_days: noticeDays");
  });

  it("has NO branch that rejects, blocks or hides a short-notice submission", () => {
    // Prove shortNotice is never used to bail out.
    const body = submitHandler;
    expect(body.length).toBeGreaterThan(0);
    // The only early returns are the validation / rate-limit ones, none of which
    // mention the notice period.
    const earlyReturns = body.match(/return json\(\{ ok: false[\s\S]*?\}, \d+\);/g) || [];
    earlyReturns.forEach((r) => {
      expect(r, `a short-notice submission must never be refused: ${r}`)
        .not.toMatch(/shortNotice|noticeDays|EXPECTED_NOTICE_DAYS/);
    });
    // And the insert is not conditional on the notice given.
    const insertAt = body.indexOf('.from("time_off").insert(');
    const shortAt = body.indexOf("const shortNotice");
    expect(insertAt).toBeGreaterThan(shortAt); // computed before, but not gating
    expect(body.slice(shortAt, insertAt)).not.toMatch(/if\s*\(\s*shortNotice/);
  });
});

describe("the caregiver is told their notice arrived — without that ever risking it", () => {
  it("sends the confirmation through the shared renderer, as the LLC's own identity", () => {
    expect(portalCode).toContain(
      'import { renderUnavailabilityEmail } from "../_shared/unavailabilityEmails.ts"',
    );
    expect(submitHandler).toContain('renderUnavailabilityEmail("confirmation"');
    // Same LLC identity the receipt email uses — never a shared/parent address.
    expect(submitHandler).toContain("sender.from_address");
    expect(submitHandler).not.toContain("sacseniorcarecrm");
  });

  it("passes the short-notice fact through, so the caregiver hears it too", () => {
    expect(submitHandler).toMatch(/renderUnavailabilityEmail\("confirmation", \{[\s\S]*?shortNotice,/);
  });

  it("names the dates in UTC — a DATE column must not print as the day before", () => {
    expect(portalCode).toContain('const ymdLabel = (ymd: string)');
    expect(portalCode).toMatch(/ymdLabel[\s\S]{0,200}timeZone: "UTC"/);
    expect(submitHandler).toContain("datesLabel: ymdRangeLabel(startsOn, endsOn)");
  });

  it("is gated on a deliverable address, exactly like the timecard receipt", () => {
    expect(submitHandler).toContain(
      "if (RESEND_KEY && staff.contact_email && !staff.email_bounced_at && sender?.from_address)",
    );
  });

  it("CANNOT fail the submission: it runs after the insert, inside a try/catch", () => {
    const insertAt = submitHandler.indexOf('.from("time_off").insert(');
    const mailAt = submitHandler.indexOf("renderUnavailabilityEmail");
    expect(insertAt).toBeGreaterThan(-1);
    expect(mailAt).toBeGreaterThan(insertAt);

    // Everything from the gate to the success response is one try/catch, and
    // that block contains no `return` — a mail problem cannot change what the
    // caregiver is told about their own submission.
    const block = submitHandler.slice(submitHandler.indexOf("if (RESEND_KEY"), submitHandler.indexOf("return json({\n      ok: true,"));
    expect(block).toContain("try {");
    expect(block).toContain("} catch (_) {");
    expect(block).not.toMatch(/\breturn\b/);
  });
});

describe("vocabulary — no employment wording reaches a caregiver", () => {
  const BANNED = ["time off", "time-off", "pto", "vacation", "sick leave", "leave request"];

  it("the portal's unavailability actions carry none of it", () => {
    // time_off (the table name) is deliberately unchanged and is not user-facing.
    const scanned = portalCode.replace(/time_off/g, "«table»");
    BANNED.forEach((w) => {
      expect(scanned.toLowerCase(), `portal code contains "${w}"`).not.toContain(w);
    });
  });

  it("the daily link email's new line uses the exact approved copy", () => {
    expect(emailCode).toContain(`const UNAVAIL_HEAD = "Need to mark days you're unavailable?"`);
    expect(emailCode).toContain(`const UNAVAIL_SUB = "Let us know which dates you can't work."`);
  });

  it("that line carries none of the banned wording", () => {
    const head = "Need to mark days you're unavailable?";
    const sub = "Let us know which dates you can't work.";
    [...BANNED, "request"].forEach((w) => {
      expect(head.toLowerCase()).not.toContain(w);
      expect(sub.toLowerCase()).not.toContain(w);
    });
  });

  it("every one of the twelve link variants renders the line", () => {
    // One entry per variant in unavailBlock, and one call site per link variant.
    const block = emailCode.match(/const unavailBlock: Record<[\s\S]*?\n\};/)?.[0] ?? "";
    const variants = ["plaintext", "letterhead", "table", "memo", "minimal", "banner",
                      "split", "checklist", "card", "receipt", "tiles", "letter"];
    variants.forEach((v) => expect(block, `no unavailability block for "${v}"`).toContain(`${v}: (t, s) =>`));
    // 12 link variants each invoke it exactly once.
    expect((emailCode.match(/\$\{unavail\(t, s\)\}/g) || []).length).toBe(12);
  });

  it("the line deep-links to the caregiver's own portal page", () => {
    expect(emailCode).toContain('const unavailHref = (url: string) => `${url}?a=unavailable`');
    expect(emailCode).toContain("unavailUrl: unavailHref(url)");
  });
});
