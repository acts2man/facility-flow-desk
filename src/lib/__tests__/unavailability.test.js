import { describe, it, expect } from "vitest";
import {
  STATUS,
  STATUS_LABEL,
  QUEUE_TABS,
  REASONS,
  REASON_VALUES,
  reasonLabel,
  SCOPE,
  scopeForDates,
  EXPECTED_NOTICE_DAYS,
  noticeDays,
  isShortNotice,
  formatNotice,
  sortSubmitted,
} from "@/lib/unavailability";

// The two live CHECK constraints on public.time_off. This change adds NO
// migration, so anything this module writes MUST be inside these sets — the
// exact reason PR #542's caregiver insert (status='pending', scope='vacation')
// was rejected by Postgres on every attempt and the queue stayed empty.
const DB_ALLOWED_STATUS = ["requested", "approved", "denied", "cancelled"];
const DB_ALLOWED_SCOPE = ["today", "week", "range", "indefinite", "permanent"];

describe("storage mapping — every written value satisfies the live CHECK constraints", () => {
  it("every STATUS code is one time_off_status_chk allows", () => {
    Object.values(STATUS).forEach((code) => {
      expect(DB_ALLOWED_STATUS, `status '${code}' would be rejected by time_off_status_chk`).toContain(code);
    });
  });

  it("every SCOPE code is one chk_scope allows", () => {
    Object.values(SCOPE).forEach((code) => {
      expect(DB_ALLOWED_SCOPE, `scope '${code}' would be rejected by chk_scope`).toContain(code);
    });
  });

  it("the codes PR #542 tried to write are NOT used anywhere", () => {
    const rejected = ["pending", "submitted", "acknowledged", "conflict"];
    rejected.forEach((code) => expect(Object.values(STATUS)).not.toContain(code));
    // Leave categories are not scopes — and are not this system's vocabulary.
    ["vacation", "sick", "bereavement", "jury_duty", "unpaid"].forEach((c) => {
      expect(Object.values(SCOPE)).not.toContain(c);
      expect(REASON_VALUES).not.toContain(c);
    });
  });

  it("scopeForDates picks a legal duration for one day and for a range", () => {
    expect(scopeForDates("2026-08-10", "2026-08-10")).toBe("today");
    expect(scopeForDates("2026-08-10", null)).toBe("today");
    expect(scopeForDates("2026-08-10", "2026-08-14")).toBe("range");
    expect(DB_ALLOWED_SCOPE).toContain(scopeForDates("2026-08-10", "2026-08-14"));
  });
});

describe("vocabulary — nobody requests, nobody approves", () => {
  it("statuses read Submitted / Acknowledged / Conflict", () => {
    expect(STATUS_LABEL[STATUS.SUBMITTED]).toBe("Submitted");
    expect(STATUS_LABEL[STATUS.ACKNOWLEDGED]).toBe("Acknowledged");
    expect(STATUS_LABEL[STATUS.CONFLICT]).toBe("Conflict");
  });

  it("the queue has exactly three tabs in order", () => {
    expect(QUEUE_TABS.map((t) => t.label)).toEqual(["Submitted", "Acknowledged", "Conflict"]);
  });

  it("no label anywhere carries employment vocabulary", () => {
    const banned = /\b(time off|time-off|pto|vacation|sick leave|approve|approved|deny|denied|leave)\b/i;
    [...Object.values(STATUS_LABEL), ...REASONS.map((r) => r.label), ...QUEUE_TABS.map((t) => t.label)]
      .forEach((label) => expect(label, `"${label}" carries employment vocabulary`).not.toMatch(banned));
  });

  it("the five reasons replace the leave categories", () => {
    expect(REASONS.map((r) => r.label)).toEqual([
      "Not available",
      "Already committed elsewhere",
      "Personal",
      "Medical",
      "Other",
    ]);
  });

  it("reasonLabel renders stored values, and degrades gracefully for legacy text", () => {
    expect(reasonLabel("committed_elsewhere")).toBe("Already committed elsewhere");
    expect(reasonLabel("medical")).toBe("Medical");
    // Office-authored labels pass through verbatim — blanket title-casing would
    // turn "No-show" into "No-Show" and "Committed elsewhere" into title case.
    expect(reasonLabel("No-show")).toBe("No-show");
    expect(reasonLabel("Committed elsewhere")).toBe("Committed elsewhere");
    // An unknown snake_case value is humanised, not left raw.
    expect(reasonLabel("family_matter")).toBe("Family matter");
    expect(reasonLabel(null)).toBeNull();
  });
});

describe("notice period — expected, never enforced", () => {
  it("counts whole days from submission to the first unavailable date", () => {
    expect(noticeDays("2026-08-20", "2026-08-06")).toBe(14);
    expect(noticeDays("2026-08-12", "2026-08-06")).toBe(6);
    expect(noticeDays("2026-08-06", "2026-08-06")).toBe(0);
  });

  it("counts correctly across a month and a year boundary", () => {
    expect(noticeDays("2026-09-03", "2026-08-30")).toBe(4);
    expect(noticeDays("2027-01-05", "2026-12-28")).toBe(8);
  });

  it("a date already past yields a negative notice rather than an error", () => {
    expect(noticeDays("2026-08-01", "2026-08-06")).toBe(-5);
  });

  it("returns null (never throws) on missing or malformed dates", () => {
    expect(noticeDays(null, "2026-08-06")).toBeNull();
    expect(noticeDays("2026-08-06", null)).toBeNull();
    expect(noticeDays("not-a-date", "2026-08-06")).toBeNull();
  });

  it("short notice is strictly under 14 days", () => {
    expect(EXPECTED_NOTICE_DAYS).toBe(14);
    expect(isShortNotice(13)).toBe(true);
    expect(isShortNotice(0)).toBe(true);
    expect(isShortNotice(-2)).toBe(true);
    expect(isShortNotice(14)).toBe(false);
    expect(isShortNotice(30)).toBe(false);
    // Unknown notice is never *called* short — it is simply unknown.
    expect(isShortNotice(null)).toBe(false);
  });

  it("formats the notice given for the row, singular and plural", () => {
    expect(formatNotice(6)).toBe("6 days' notice");
    expect(formatNotice(1)).toBe("1 day's notice");
    expect(formatNotice(0)).toBe("Same-day notice");
    expect(formatNotice(-3)).toBe("Submitted after the date");
    expect(formatNotice(null)).toBe("Notice unknown");
  });
});

describe("Submitted ordering — short notice first, nothing hidden", () => {
  const row = (id, days, startsOn, requestedAt) => ({
    id, noticeDays: days, starts_on: startsOn, requested_at: requestedAt,
  });

  it("sorts short-notice rows above the rest", () => {
    const sorted = sortSubmitted([
      row("plenty", 30, "2026-09-05", "2026-08-06T10:00:00Z"),
      row("short", 3, "2026-08-09", "2026-08-06T09:00:00Z"),
    ]);
    expect(sorted.map((r) => r.id)).toEqual(["short", "plenty"]);
  });

  it("orders short-notice rows by soonest start — the tightest coverage first", () => {
    const sorted = sortSubmitted([
      row("b", 10, "2026-08-16", "2026-08-06T12:00:00Z"),
      row("a", 2, "2026-08-08", "2026-08-06T08:00:00Z"),
      row("c", 6, "2026-08-12", "2026-08-06T11:00:00Z"),
    ]);
    expect(sorted.map((r) => r.id)).toEqual(["a", "c", "b"]);
  });

  it("orders the rest newest-submitted first", () => {
    const sorted = sortSubmitted([
      row("older", 20, "2026-08-26", "2026-08-01T00:00:00Z"),
      row("newer", 25, "2026-08-31", "2026-08-05T00:00:00Z"),
    ]);
    expect(sorted.map((r) => r.id)).toEqual(["newer", "older"]);
  });

  it("NEVER drops a row — sorting is the only thing that happens", () => {
    const input = [
      row("a", -4, "2026-08-02", "2026-08-06T08:00:00Z"), // already past
      row("b", 0, "2026-08-06", "2026-08-06T09:00:00Z"),  // same-day
      row("c", 40, "2026-09-15", "2026-08-06T10:00:00Z"),
      row("d", null, "2026-08-20", null),                 // unknown notice
    ];
    const sorted = sortSubmitted(input);
    expect(sorted).toHaveLength(input.length);
    expect(sorted.map((r) => r.id).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("does not mutate the array it was given", () => {
    const input = [row("x", 30, "2026-09-05", "2026-08-06T10:00:00Z"), row("y", 1, "2026-08-07", "2026-08-06T09:00:00Z")];
    const before = input.map((r) => r.id);
    sortSubmitted(input);
    expect(input.map((r) => r.id)).toEqual(before);
  });

  it("handles an empty or missing list", () => {
    expect(sortSubmitted([])).toEqual([]);
    expect(sortSubmitted(null)).toEqual([]);
  });
});
