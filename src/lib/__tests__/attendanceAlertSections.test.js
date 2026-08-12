// The split that /attendance-alerts exists for, plus the gate that decides who
// gets an email. Both are pure functions precisely so they can be pinned here.

import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Test doubles ────────────────────────────────────────────────────────────
// attendanceAlertEmails.js talks to the Supabase client and to the deployed
// crm-send-messages sender. Both are stubbed: a unit test must never reach a
// database or send mail.
//
// `claimed` models the ONE guarantee the whole module rests on — the
// compare-and-swap `WHERE last_escalated_at IS NULL`. The fake update returns a
// row the first time an id is claimed and an empty array every time after, the
// same way Postgres does.
const claimed = new Set();
const mock = {
  invoke: vi.fn(async () => ({ data: { ok: true } })),
  threadFilter: vi.fn(async () => []),
  threadCreate: vi.fn(async () => ({ id: "thread-1" })),
  released: [],
};

function fakeUpdateBuilder(table, patch) {
  const state = { id: null, requireNullEscalation: false };
  const builder = {
    eq(col, val) { if (col === "id") state.id = val; return builder; },
    is(col) { if (col === "last_escalated_at") state.requireNullEscalation = true; return builder; },
    select() { return builder; },
    maybeSingle: async () => ({ data: null, error: null }),
    // Awaiting the builder runs the "statement".
    then(resolve) {
      if (table === "system_alert" && state.requireNullEscalation) {
        if (claimed.has(state.id)) return resolve({ data: [], error: null }); // lost the race
        claimed.add(state.id);
        return resolve({ data: [{ id: state.id }], error: null });
      }
      if (table === "system_alert" && patch?.last_escalated_at === null) {
        claimed.delete(state.id);
        mock.released.push(state.id);
      }
      return resolve({ data: [], error: null });
    },
  };
  return builder;
}

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    from: (table) => ({
      update: (patch) => fakeUpdateBuilder(table, patch),
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        in: async () => ({ data: [], error: null }),
      }),
    }),
  },
}));

vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: {
      CommunicationThread: {
        filter: (...a) => mock.threadFilter(...a),
        create: (...a) => mock.threadCreate(...a),
      },
    },
    functions: { invoke: (...a) => mock.invoke(...a) },
  },
}));

import {
  SECTION,
  sectionOf,
  emailsTeamLeads,
  splitAlertSections,
  sortNotices,
  COVERAGE_EMAIL_TYPES,
} from "@/lib/attendanceAlertSections";
import {
  eligibleForTeamLeadEmail,
  buildCoverageEmail,
  sweepCoverageAlertEmails,
  TEAM_LEAD_EMAILS,
} from "@/lib/attendanceAlertEmails";

beforeEach(() => {
  claimed.clear();
  mock.released = [];
  mock.invoke.mockClear();
  mock.threadFilter.mockClear();
  mock.threadCreate.mockClear();
  mock.invoke.mockImplementation(async () => ({ data: { ok: true } }));
});

const alert = (over = {}) => ({
  id: "a1",
  alert_type: "caregiver_absent",
  triggered_at: "2026-08-12T15:00:00Z",
  resolved_at: null,
  last_escalated_at: null,
  ...over,
});

describe("sectionOf", () => {
  it("puts the three coverage types in the urgent section", () => {
    ["no_call_no_show", "caregiver_absent", "caregiver_late"].forEach((t) => {
      expect(sectionOf(alert({ alert_type: t }))).toBe(SECTION.URGENT);
    });
  });

  it("puts link_send_failure in the urgent section — caregivers receiving nothing is live", () => {
    expect(sectionOf(alert({ alert_type: "link_send_failure" }))).toBe(SECTION.URGENT);
  });

  it("puts unavailability_notice in the notices section", () => {
    expect(sectionOf(alert({ alert_type: "unavailability_notice" }))).toBe(SECTION.NOTICE);
  });

  it("puts ach_enrollment_gap below both — payroll hygiene, not coverage", () => {
    expect(sectionOf(alert({ alert_type: "ach_enrollment_gap" }))).toBe(SECTION.PAYROLL);
  });

  it("never drops an unknown type", () => {
    expect(sectionOf(alert({ alert_type: "some_future_type" }))).toBe(SECTION.OTHER);
    expect(sectionOf(alert({ alert_type: null }))).toBe(SECTION.OTHER);
  });
});

describe("splitAlertSections", () => {
  it("orders the urgent section newest first — today's no-show on top", () => {
    const out = splitAlertSections([
      alert({ id: "old", triggered_at: "2026-07-28T23:00:00Z" }),
      alert({ id: "today", triggered_at: "2026-08-12T14:00:00Z" }),
      alert({ id: "mid", triggered_at: "2026-08-03T14:00:00Z" }),
    ]);
    expect(out.urgent.map((a) => a.id)).toEqual(["today", "mid", "old"]);
  });

  it("keeps every alert — nothing is filtered away by the split", () => {
    const input = [
      alert({ id: "u", alert_type: "no_call_no_show" }),
      alert({ id: "n", alert_type: "unavailability_notice" }),
      alert({ id: "p", alert_type: "ach_enrollment_gap" }),
      alert({ id: "o", alert_type: "brand_new_type" }),
    ];
    const out = splitAlertSections(input);
    const total = out.urgent.length + out.notice.length + out.payroll.length + out.other.length;
    expect(total).toBe(input.length);
  });
});

describe("sortNotices", () => {
  // The real rows from the live queue: Eparama's Aug 11 notice arrived AFTER
  // Deaja's Aug 27 one, and must still rank above it.
  const eparama = alert({ id: "eparama", alert_type: "unavailability_notice", triggered_at: "2026-08-11T05:00:00Z" });
  const deaja = alert({ id: "deaja", alert_type: "unavailability_notice", triggered_at: "2026-08-10T21:24:00Z" });
  const timoci = alert({ id: "timoci", alert_type: "unavailability_notice", triggered_at: "2026-08-04T23:42:00Z" });

  it("sorts by START DATE ascending, not by when the notice arrived", () => {
    const sorted = sortNotices([deaja, timoci, eparama], {
      eparama: "2026-08-11",
      deaja: "2026-08-27",
      timoci: "2026-09-21",
    });
    expect(sorted.map((a) => a.id)).toEqual(["eparama", "deaja", "timoci"]);
  });

  it("sorts a notice with no known start date LAST, never first", () => {
    const sorted = sortNotices([eparama, deaja], { deaja: "2026-08-27" });
    expect(sorted.map((a) => a.id)).toEqual(["deaja", "eparama"]);
  });

  it("does not mutate the input array", () => {
    const input = [deaja, eparama];
    sortNotices(input, { eparama: "2026-08-11", deaja: "2026-08-27" });
    expect(input.map((a) => a.id)).toEqual(["deaja", "eparama"]);
  });
});

describe("emailsTeamLeads", () => {
  it("is exactly the three coverage types", () => {
    expect(COVERAGE_EMAIL_TYPES).toEqual(["no_call_no_show", "caregiver_absent", "caregiver_late"]);
  });

  it("NEVER emails on an unavailability notice — that is the noise being removed", () => {
    expect(emailsTeamLeads(alert({ alert_type: "unavailability_notice" }))).toBe(false);
  });

  it("does not email on link_send_failure — it names no caregiver, home or shift", () => {
    expect(emailsTeamLeads(alert({ alert_type: "link_send_failure" }))).toBe(false);
  });

  it("does not email on ach_enrollment_gap", () => {
    expect(emailsTeamLeads(alert({ alert_type: "ach_enrollment_gap" }))).toBe(false);
  });
});

describe("eligibleForTeamLeadEmail", () => {
  const now = Date.parse("2026-08-12T16:00:00Z");

  it("takes a fresh coverage alert", () => {
    const rows = eligibleForTeamLeadEmail([alert({ triggered_at: "2026-08-12T15:00:00Z" })], { now });
    expect(rows.map((r) => r.id)).toEqual(["a1"]);
  });

  it("skips one already emailed — the row latch, not component state", () => {
    const rows = eligibleForTeamLeadEmail(
      [alert({ last_escalated_at: "2026-08-12T15:01:00Z" })],
      { now },
    );
    expect(rows).toEqual([]);
  });

  it("skips one already resolved", () => {
    const rows = eligibleForTeamLeadEmail([alert({ resolved_at: "2026-08-12T15:30:00Z" })], { now });
    expect(rows).toEqual([]);
  });

  it("skips the pre-existing backlog rather than firing five emails on first load", () => {
    const rows = eligibleForTeamLeadEmail(
      [
        alert({ id: "jul28", triggered_at: "2026-07-28T23:00:00Z" }),
        alert({ id: "aug03", triggered_at: "2026-08-03T14:41:00Z" }),
        alert({ id: "fresh", triggered_at: "2026-08-12T15:00:00Z" }),
      ],
      { now },
    );
    expect(rows.map((r) => r.id)).toEqual(["fresh"]);
  });

  it("never returns an unavailability notice, however fresh", () => {
    const rows = eligibleForTeamLeadEmail(
      [alert({ alert_type: "unavailability_notice", triggered_at: "2026-08-12T15:59:00Z" })],
      { now },
    );
    expect(rows).toEqual([]);
  });
});

describe("buildCoverageEmail", () => {
  const facts = {
    caregiver: "Jone Tunidau",
    home: "#26 Loving Legacy Senior Care II",
    day: "Tue, Aug 4, 2026",
    phone: "(916) 555-0134",
  };

  it("carries caregiver, home and date in the subject — it may be all that is read", () => {
    const { subject } = buildCoverageEmail(alert(), facts);
    expect(subject).toBe("Uncovered: Jone Tunidau - #26 Loving Legacy Senior Care II - Tue, Aug 4, 2026");
  });

  it("includes the phone number and a link to the alerts page", () => {
    const { lines } = buildCoverageEmail(alert({ description: "Coverage needed." }), facts);
    const body = lines.join("\n");
    expect(body).toContain("(916) 555-0134");
    expect(body).toContain("Coverage needed.");
    expect(body).toContain("https://sacseniorcarecrm.com/attendance-alerts");
  });

  it("says so plainly when there is no phone on file", () => {
    const { lines } = buildCoverageEmail(alert(), { ...facts, phone: null });
    expect(lines.join("\n")).toContain("No phone number on file for Jone Tunidau.");
  });

  it("names what happened for each coverage type", () => {
    expect(buildCoverageEmail(alert({ alert_type: "no_call_no_show" }), facts).lines.join("\n"))
      .toContain("No call, no show");
    expect(buildCoverageEmail(alert({ alert_type: "caregiver_late" }), facts).lines.join("\n"))
      .toContain("Running late");
  });
});

describe("sweepCoverageAlertEmails — once, and only once", () => {
  const now = Date.parse("2026-08-12T16:00:00Z");
  const fresh = () => alert({ id: "fresh", triggered_at: "2026-08-12T15:00:00Z" });

  it("emails both Team Leads in one message", async () => {
    const sent = await sweepCoverageAlertEmails([fresh()], { now });
    expect(sent).toEqual(["fresh"]);
    expect(mock.invoke).toHaveBeenCalledTimes(1);

    const [fn, body] = mock.invoke.mock.calls[0];
    expect(fn).toBe("crmSendMessage");
    TEAM_LEAD_EMAILS.forEach((e) => expect(body.to_email).toContain(e));
    expect(body.bypass_sandbox).toBe(true);
    expect(body.subject).toMatch(/^Uncovered: /);
    // The caregiver is never copied.
    expect(body.cc).toBeUndefined();
    expect(body.bcc).toBeUndefined();
  });

  it("sends ONCE across repeated sweeps — a refetch or a second tab cannot double-send", async () => {
    const alerts = [fresh()];
    await sweepCoverageAlertEmails(alerts, { now });
    await sweepCoverageAlertEmails(alerts, { now });
    await Promise.all([
      sweepCoverageAlertEmails(alerts, { now }),
      sweepCoverageAlertEmails(alerts, { now }),
    ]);
    expect(mock.invoke).toHaveBeenCalledTimes(1);
  });

  it("sends nothing at all for a page full of unavailability notices", async () => {
    const notices = Array.from({ length: 11 }, (_, i) =>
      alert({ id: `n${i}`, alert_type: "unavailability_notice", triggered_at: "2026-08-12T15:30:00Z" }),
    );
    const sent = await sweepCoverageAlertEmails(notices, { now });
    expect(sent).toEqual([]);
    expect(mock.invoke).not.toHaveBeenCalled();
  });

  it("releases the claim when the send fails, so the alert is not lost", async () => {
    // crm-send-messages answers 200 with { error } rather than throwing.
    mock.invoke.mockImplementation(async () => ({ data: { error: "resend_failed" } }));
    const sent = await sweepCoverageAlertEmails([fresh()], { now });
    expect(sent).toEqual([]);
    expect(mock.released).toEqual(["fresh"]);
    expect(claimed.has("fresh")).toBe(false); // free for the next pass to retry
  });

  it("never throws — a mail problem must not break the page showing the alert", async () => {
    mock.invoke.mockImplementation(async () => { throw new Error("network down"); });
    await expect(sweepCoverageAlertEmails([fresh()], { now })).resolves.toEqual([]);
  });
});
