import { describe, it, expect } from "vitest";
import {
  addDaysISO,
  diffDaysISO,
  dowOfISO,
  indexCadenceByTrack,
  trackLabel,
  agesByDueDate,
  isWeeklyReportDay,
  dowLabel,
  formatLadder,
  joinWithAnd,
  formatDateLong,
  cadenceSentence,
  parseDayList,
  formatDayList,
  cadenceDraftFromRow,
  cadencePayloadFromDraft,
  validateCadenceDraft,
  isCadenceDraftValid,
  diffCadenceSnapshot,
  formatCadenceValue,
  cadenceFieldLabel,
} from "@/lib/collectionsCadence";

// The five live rows of public.collections_cadence, verbatim.
const CADENCE_ROWS = [
  { track: "private_pay",  label: "Private Pay",             sort_order: 10, pre_due_days: [7, 3, 1], pre_due_days_manual: [7, 3, 1], pre_due_auto_send: true,  pre_due_auto_send_from: "2026-09-27", post_due_days: [1, 7, 14, 30], repeat_interval_days: 14,   contact_floor_days: 0,  weekly_report_dow: null, age_by_due_date: true,  enabled: true },
  { track: "program_fast", label: "Program payers - fast",   sort_order: 20, pre_due_days: null,      pre_due_days_manual: null,      pre_due_auto_send: false, pre_due_auto_send_from: null,         post_due_days: [14],           repeat_interval_days: 14,   contact_floor_days: 14, weekly_report_dow: null, age_by_due_date: true,  enabled: true },
  { track: "program_slow", label: "Program payers - claims", sort_order: 30, pre_due_days: null,      pre_due_days_manual: null,      pre_due_auto_send: false, pre_due_auto_send_from: null,         post_due_days: [45],           repeat_interval_days: 14,   contact_floor_days: 45, weekly_report_dow: null, age_by_due_date: true,  enabled: true },
  { track: "mastercare",   label: "MasterCare",              sort_order: 40, pre_due_days: null,      pre_due_days_manual: null,      pre_due_auto_send: false, pre_due_auto_send_from: null,         post_due_days: [45],           repeat_interval_days: 14,   contact_floor_days: 45, weekly_report_dow: 5,    age_by_due_date: false, enabled: true },
  { track: "excluded",     label: "Not collected",           sort_order: 90, pre_due_days: null,      pre_due_days_manual: null,      pre_due_auto_send: false, pre_due_auto_send_from: null,         post_due_days: null,           repeat_interval_days: null, contact_floor_days: 0,  weekly_report_dow: null, age_by_due_date: true,  enabled: true },
];

const BY_TRACK = indexCadenceByTrack(CADENCE_ROWS);

describe("ISO date helpers", () => {
  it("adds days across a month boundary without timezone drift", () => {
    expect(addDaysISO("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDaysISO("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDaysISO("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("survives a DST transition (Mar 8 2026, US spring forward)", () => {
    // A local-time implementation returns 23h and truncates to the same day.
    expect(addDaysISO("2026-03-07", 1)).toBe("2026-03-08");
    expect(diffDaysISO("2026-03-09", "2026-03-07")).toBe(2);
  });

  it("diffs in whole days, signed", () => {
    expect(diffDaysISO("2026-09-02", "2026-08-30")).toBe(3);
    expect(diffDaysISO("2026-08-30", "2026-09-02")).toBe(-3);
    expect(diffDaysISO(null, "2026-09-02")).toBeNull();
  });

  it("returns null rather than an Invalid Date for junk", () => {
    expect(addDaysISO("", 1)).toBeNull();
    expect(addDaysISO("not-a-date", 1)).toBeNull();
    expect(dowOfISO("nope")).toBeNull();
  });

  it("reads day-of-week the way weekly_report_dow numbers it (0=Sunday)", () => {
    // 2026-09-04 is a Friday.
    expect(dowOfISO("2026-09-04")).toBe(5);
    expect(dowOfISO("2026-09-06")).toBe(0);
  });
});

describe("indexCadenceByTrack", () => {
  it("keys the enabled rows by track", () => {
    expect(Object.keys(BY_TRACK).sort()).toEqual([
      "excluded", "mastercare", "private_pay", "program_fast", "program_slow",
    ]);
    expect(BY_TRACK.private_pay.post_due_days).toEqual([1, 7, 14, 30]);
  });

  it("drops disabled rows and rows with no track", () => {
    const map = indexCadenceByTrack([
      { track: "private_pay", enabled: false },
      { track: null, enabled: true },
      { track: "mastercare", enabled: true },
    ]);
    expect(Object.keys(map)).toEqual(["mastercare"]);
  });

  it("treats a row with no `enabled` column as enabled", () => {
    expect(Object.keys(indexCadenceByTrack([{ track: "private_pay" }]))).toEqual(["private_pay"]);
  });
});

describe("trackLabel — never render a raw track key", () => {
  it("resolves the cadence label", () => {
    expect(trackLabel("mastercare", BY_TRACK)).toBe("MasterCare");
    expect(trackLabel("program_slow", BY_TRACK)).toBe("Program payers - claims");
  });

  it("falls back to the key when the cadence table is unreadable (RLS)", () => {
    // A non-finance reader gets [] from collections_cadence. An unresolved key
    // still beats a blank cell.
    expect(trackLabel("mastercare", {})).toBe("mastercare");
  });

  it("says so when there is no track at all", () => {
    expect(trackLabel(null, BY_TRACK)).toBe("No track");
    expect(trackLabel("", BY_TRACK)).toBe("No track");
  });
});

describe("agesByDueDate — the aging-badge gate", () => {
  it("is false for MasterCare, true for every other live track", () => {
    expect(agesByDueDate(BY_TRACK.mastercare)).toBe(false);
    expect(agesByDueDate(BY_TRACK.private_pay)).toBe(true);
    expect(agesByDueDate(BY_TRACK.program_slow)).toBe(true);
  });

  it("defaults to true when no cadence row is readable", () => {
    expect(agesByDueDate(null)).toBe(true);
  });
});

describe("isWeeklyReportDay", () => {
  it("is true only on the track's weekly_report_dow", () => {
    expect(isWeeklyReportDay(BY_TRACK.mastercare, "2026-09-04")).toBe(true);  // Friday
    expect(isWeeklyReportDay(BY_TRACK.mastercare, "2026-09-03")).toBe(false); // Thursday
  });

  it("is false for a track with no batch day", () => {
    expect(isWeeklyReportDay(BY_TRACK.private_pay, "2026-09-04")).toBe(false);
    expect(isWeeklyReportDay(null, "2026-09-04")).toBe(false);
  });
});

describe("dowLabel", () => {
  it("names the batch day", () => {
    expect(dowLabel(5)).toBe("Friday");
    expect(dowLabel(0)).toBe("Sunday");
  });

  it("returns null for no day and for junk", () => {
    expect(dowLabel(null)).toBeNull();
    expect(dowLabel(7)).toBeNull();
    expect(dowLabel("x")).toBeNull();
  });
});

describe("formatLadder", () => {
  it("reads a ladder as prose", () => {
    expect(formatLadder([7, 3, 1], "before due")).toBe("7, 3 and 1 days before due");
    expect(formatLadder([1, 7, 14, 30], "past due")).toBe("1, 7, 14 and 30 days past due");
  });

  it("handles a one-rung ladder and a one-day rung", () => {
    expect(formatLadder([14], "past due")).toBe("14 days past due");
    expect(formatLadder([1], "past due")).toBe("1 day past due");
  });

  it("returns null for an absent ladder so the caller can omit the line", () => {
    expect(formatLadder(null)).toBeNull();
    expect(formatLadder([])).toBeNull();
  });
});

const rowFor = (track) => CADENCE_ROWS.find((r) => r.track === track);

describe("joinWithAnd", () => {
  it("joins without an Oxford comma", () => {
    expect(joinWithAnd([7, 3, 1])).toBe("7, 3 and 1");
    expect(joinWithAnd([1, 7, 14, 30])).toBe("1, 7, 14 and 30");
  });

  it("handles one entry and none", () => {
    expect(joinWithAnd([45])).toBe("45");
    expect(joinWithAnd([])).toBe("");
    expect(joinWithAnd(null)).toBe("");
  });
});

describe("formatDateLong", () => {
  it("reads a stored date the way an owner does", () => {
    expect(formatDateLong("2026-09-27")).toBe("Sep 27, 2026");
    expect(formatDateLong("2026-01-01")).toBe("Jan 1, 2026");
  });

  it("does not slip a day (UTC-anchored, not local)", () => {
    // A local-midnight parse in any zone west of UTC renders Dec 31.
    expect(formatDateLong("2026-01-01T00:00:00Z")).toBe("Jan 1, 2026");
    expect(formatDateLong("2026-12-31")).toBe("Dec 31, 2026");
  });

  it("returns null rather than 'Invalid Date'", () => {
    expect(formatDateLong(null)).toBeNull();
    expect(formatDateLong("")).toBeNull();
    expect(formatDateLong("not-a-date")).toBeNull();
  });
});

describe("cadenceSentence — the point of the settings screen", () => {
  it("reads Private Pay in full", () => {
    expect(cadenceSentence(rowFor("private_pay"))).toBe(
      "Private Pay: emailed payers get a reminder 7, 3 and 1 days before the due date, " +
        "automatically starting Sep 27, 2026. Hand-delivered invoices become tasks on the " +
        "same schedule. After the due date, cases surface on day 1, 7, 14 and 30, then " +
        "every 14 days."
    );
  });

  it("reads MasterCare as a weekly batch behind a contact floor", () => {
    expect(cadenceSentence(rowFor("mastercare"))).toBe(
      "MasterCare: worked as a Friday batch. No collections contact until 45 days past " +
        "due. Aging buckets are not shown."
    );
  });

  it("collapses a post-due ladder the contact floor already covers", () => {
    // program_fast: floor 14, ladder [14] — one rule, said once.
    expect(cadenceSentence(rowFor("program_fast"))).toBe(
      "Program payers - fast: no collections contact until 14 days past due."
    );
  });

  it("keeps the post-due ladder when a milestone sits beyond the floor", () => {
    const row = { ...rowFor("program_fast"), post_due_days: [14, 30], contact_floor_days: 14 };
    expect(cadenceSentence(row)).toBe(
      "Program payers - fast: after the due date, cases surface on day 14 and 30, then " +
        "every 14 days. No collections contact until 14 days past due."
    );
  });

  it("says plainly when a track is never collected", () => {
    expect(cadenceSentence(rowFor("excluded"))).toBe(
      "Not collected: never surfaces in the collections queue."
    );
  });

  it("says a disabled track is off, and nothing else", () => {
    expect(cadenceSentence({ ...rowFor("private_pay"), enabled: false })).toBe(
      "Private Pay: turned off — nothing on this track surfaces in the collections queue."
    );
  });

  it("calls out an auto-send switch that can never fire", () => {
    const row = { ...rowFor("private_pay"), pre_due_auto_send_from: null };
    expect(cadenceSentence(row)).toContain(
      "automatically — but with no start date set, auto-send never activates"
    );
  });

  it("says who sends when auto-send is off", () => {
    const row = { ...rowFor("private_pay"), pre_due_auto_send: false };
    expect(cadenceSentence(row)).toContain(
      "emailed payers get a reminder 7, 3 and 1 days before the due date, queued for someone to send"
    );
  });

  it("spells out a hand-delivered ladder that differs from the emailed one", () => {
    const row = { ...rowFor("private_pay"), pre_due_days_manual: [10, 5] };
    expect(cadenceSentence(row)).toContain(
      "Hand-delivered invoices become tasks 10 and 5 days before the due date."
    );
  });

  it("drops the repeat clause when there is no repeat interval", () => {
    const row = { ...rowFor("private_pay"), repeat_interval_days: null };
    expect(cadenceSentence(row)).toContain("cases surface on day 1, 7, 14 and 30.");
    expect(cadenceSentence(row)).not.toContain("then every");
  });

  it("returns an empty string for no row at all", () => {
    expect(cadenceSentence(null)).toBe("");
  });
});

describe("parseDayList / formatDayList", () => {
  it("round-trips a ladder", () => {
    expect(parseDayList("7, 3, 1").days).toEqual([7, 3, 1]);
    expect(formatDayList([7, 3, 1])).toBe("7, 3, 1");
  });

  it("accepts spaces and newlines as separators", () => {
    expect(parseDayList("7 3\n1").days).toEqual([7, 3, 1]);
  });

  it("treats a blank field as NULL, not an empty array", () => {
    expect(parseDayList("").days).toBeNull();
    expect(parseDayList("   ").days).toBeNull();
    expect(formatDayList(null)).toBe("");
    expect(formatDayList([])).toBe("");
  });

  it("reports junk instead of silently dropping it", () => {
    const { days, invalid } = parseDayList("7, e, 1");
    expect(days).toEqual([7, 1]);
    expect(invalid).toEqual(["e"]);
  });
});

describe("cadenceDraftFromRow / cadencePayloadFromDraft", () => {
  it("round-trips a live row unchanged", () => {
    const row = rowFor("private_pay");
    const payload = cadencePayloadFromDraft(cadenceDraftFromRow(row));
    expect(payload).toEqual({
      label: "Private Pay",
      pre_due_days: [7, 3, 1],
      pre_due_days_manual: [7, 3, 1],
      pre_due_auto_send: true,
      pre_due_auto_send_from: "2026-09-27",
      post_due_days: [1, 7, 14, 30],
      repeat_interval_days: 14,
      repeat_in_work_days: false,
      contact_floor_days: 0,
      weekly_report_dow: null,
      age_by_due_date: true,
      enabled: true,
    });
  });

  it("carries repeat_in_work_days and says business days in the sentence", () => {
    const row = { ...rowFor("private_pay"), repeat_interval_days: 3, repeat_in_work_days: true };
    const payload = cadencePayloadFromDraft(cadenceDraftFromRow(row));
    expect(payload.repeat_in_work_days).toBe(true);
    expect(payload.repeat_interval_days).toBe(3);
    expect(cadenceSentence(row)).toContain("then every 3 business days");
    expect(cadenceSentence({ ...row, repeat_in_work_days: false })).toContain("then every 3 days");
  });

  it("keeps weekly_report_dow = 0 (Sunday) rather than nulling it", () => {
    const draft = cadenceDraftFromRow({ ...rowFor("mastercare"), weekly_report_dow: 0 });
    expect(draft.weekly_report_dow).toBe("0");
    expect(cadencePayloadFromDraft(draft).weekly_report_dow).toBe(0);
  });

  it("never emits `track` — the one column the UI may not write", () => {
    const payload = cadencePayloadFromDraft(cadenceDraftFromRow(rowFor("mastercare")));
    expect(payload).not.toHaveProperty("track");
    expect(payload).not.toHaveProperty("id");
  });

  it("blanks become null, except the NOT NULL contact floor", () => {
    const payload = cadencePayloadFromDraft({
      label: "X",
      pre_due_days: "",
      pre_due_days_manual: "",
      pre_due_auto_send: false,
      pre_due_auto_send_from: "",
      post_due_days: "",
      repeat_interval_days: "",
      contact_floor_days: "",
      weekly_report_dow: "",
      age_by_due_date: true,
      enabled: true,
    });
    expect(payload.pre_due_days).toBeNull();
    expect(payload.post_due_days).toBeNull();
    expect(payload.repeat_interval_days).toBeNull();
    expect(payload.pre_due_auto_send_from).toBeNull();
    expect(payload.weekly_report_dow).toBeNull();
    expect(payload.contact_floor_days).toBe(0);
  });
});

describe("validateCadenceDraft", () => {
  const base = () => cadenceDraftFromRow(rowFor("private_pay"));

  it("passes every live row", () => {
    for (const row of CADENCE_ROWS) {
      expect(isCadenceDraftValid(cadenceDraftFromRow(row))).toBe(true);
    }
  });

  it("requires a label", () => {
    const { errors } = validateCadenceDraft({ ...base(), label: "  " });
    expect(errors.label).toBeTruthy();
  });

  it("rejects a pre-due ladder that is not descending", () => {
    const { errors } = validateCadenceDraft({ ...base(), pre_due_days: "1, 3, 7" });
    expect(errors.pre_due_days).toMatch(/largest first/);
  });

  it("rejects repeats in a ladder", () => {
    expect(validateCadenceDraft({ ...base(), pre_due_days: "7, 7, 1" }).errors.pre_due_days)
      .toBeTruthy();
    expect(validateCadenceDraft({ ...base(), post_due_days: "1, 7, 7" }).errors.post_due_days)
      .toBeTruthy();
  });

  it("rejects a post-due ladder that is not ascending", () => {
    const { errors } = validateCadenceDraft({ ...base(), post_due_days: "30, 14, 7" });
    expect(errors.post_due_days).toMatch(/smallest first/);
  });

  it("rejects non-positive ladder entries", () => {
    expect(validateCadenceDraft({ ...base(), pre_due_days: "7, 0" }).errors.pre_due_days)
      .toMatch(/positive/);
    expect(validateCadenceDraft({ ...base(), post_due_days: "-1, 7" }).errors.post_due_days)
      .toMatch(/positive/);
  });

  it("caps a pre-due ladder at five entries", () => {
    expect(validateCadenceDraft({ ...base(), pre_due_days: "30, 14, 7, 3, 1" }).errors.pre_due_days)
      .toBeUndefined();
    expect(
      validateCadenceDraft({ ...base(), pre_due_days: "45, 30, 14, 7, 3, 1" }).errors.pre_due_days
    ).toMatch(/at most 5/);
  });

  it("does not cap the post-due ladder", () => {
    const { errors } = validateCadenceDraft({ ...base(), post_due_days: "1, 7, 14, 30, 45, 60" });
    expect(errors.post_due_days).toBeUndefined();
  });

  it("rejects junk in a ladder rather than saving the salvageable half", () => {
    const { errors } = validateCadenceDraft({ ...base(), post_due_days: "1, seven, 14" });
    expect(errors.post_due_days).toMatch(/not a whole number/);
  });

  it("allows contact_floor_days of 0 but not a negative", () => {
    expect(validateCadenceDraft({ ...base(), contact_floor_days: "0" }).errors.contact_floor_days)
      .toBeUndefined();
    expect(validateCadenceDraft({ ...base(), contact_floor_days: "-1" }).errors.contact_floor_days)
      .toMatch(/negative/);
  });

  it("allows a null auto-send date, and any date", () => {
    expect(
      validateCadenceDraft({ ...base(), pre_due_auto_send_from: "" }).errors.pre_due_auto_send_from
    ).toBeUndefined();
    expect(
      validateCadenceDraft({ ...base(), pre_due_auto_send_from: "2019-01-01" })
        .errors.pre_due_auto_send_from
    ).toBeUndefined();
    expect(
      validateCadenceDraft({ ...base(), pre_due_auto_send_from: "2099-12-31" })
        .errors.pre_due_auto_send_from
    ).toBeUndefined();
  });

  it("WARNS (never blocks) when auto-send is on with no start date", () => {
    const draft = { ...base(), pre_due_auto_send: true, pre_due_auto_send_from: "" };
    const { errors, warnings } = validateCadenceDraft(draft);
    expect(errors.pre_due_auto_send_from).toBeUndefined();
    expect(warnings.pre_due_auto_send_from).toBe("Auto-send will never activate.");
    expect(isCadenceDraftValid(draft)).toBe(true);
  });

  it("does not warn when auto-send is off with no start date", () => {
    const { warnings } = validateCadenceDraft({
      ...base(),
      pre_due_auto_send: false,
      pre_due_auto_send_from: "",
    });
    expect(warnings.pre_due_auto_send_from).toBeUndefined();
  });

  it("rejects a repeat interval of zero, allows a blank one", () => {
    expect(
      validateCadenceDraft({ ...base(), repeat_interval_days: "0" }).errors.repeat_interval_days
    ).toBeTruthy();
    expect(
      validateCadenceDraft({ ...base(), repeat_interval_days: "" }).errors.repeat_interval_days
    ).toBeUndefined();
  });
});

describe("diffCadenceSnapshot — whole-row snapshots into a change list", () => {
  const before = {
    id: "abc", track: "private_pay", label: "Private Pay", sort_order: 10,
    pre_due_days: [7, 3, 1], post_due_days: [1, 7, 14, 30], contact_floor_days: 0,
    pre_due_auto_send: false, pre_due_auto_send_from: null, enabled: true,
  };

  it("returns only what changed", () => {
    const after = { ...before, pre_due_auto_send: true, pre_due_auto_send_from: "2026-09-27" };
    expect(diffCadenceSnapshot(before, after)).toEqual([
      {
        field: "pre_due_auto_send",
        label: "Auto-send emailed reminders",
        before: false,
        after: true,
      },
      {
        field: "pre_due_auto_send_from",
        label: "Auto-send start date",
        before: null,
        after: "2026-09-27",
      },
    ]);
  });

  it("compares arrays by value, not by identity", () => {
    expect(diffCadenceSnapshot(before, { ...before, pre_due_days: [7, 3, 1] })).toEqual([]);
    const changed = diffCadenceSnapshot(before, { ...before, pre_due_days: [7, 1] });
    expect(changed).toHaveLength(1);
    expect(changed[0].field).toBe("pre_due_days");
  });

  it("reports in the declared field order, not object key order", () => {
    const after = { ...before, contact_floor_days: 5, label: "Private Pay (PP)" };
    expect(diffCadenceSnapshot(before, after).map((c) => c.field)).toEqual([
      "label",
      "contact_floor_days",
    ]);
  });

  it("still surfaces a column the app does not know about", () => {
    const changed = diffCadenceSnapshot({ ...before, future_col: 1 }, { ...before, future_col: 2 });
    expect(changed.map((c) => c.field)).toEqual(["future_col"]);
    expect(changed[0].label).toBe("future_col");
  });

  it("survives a missing or malformed snapshot", () => {
    expect(diffCadenceSnapshot(null, null)).toEqual([]);
    expect(diffCadenceSnapshot(undefined, before).map((c) => c.field)).toContain("label");
  });
});

describe("formatCadenceValue", () => {
  it("renders each column type the way the history table should read", () => {
    expect(formatCadenceValue("pre_due_days", [7, 3, 1])).toBe("7, 3, 1");
    expect(formatCadenceValue("pre_due_days", null)).toBe("—");
    expect(formatCadenceValue("pre_due_days", [])).toBe("—");
    expect(formatCadenceValue("pre_due_auto_send", true)).toBe("Yes");
    expect(formatCadenceValue("pre_due_auto_send", false)).toBe("No");
    expect(formatCadenceValue("pre_due_auto_send_from", "2026-09-27")).toBe("Sep 27, 2026");
    expect(formatCadenceValue("weekly_report_dow", 5)).toBe("Friday");
    expect(formatCadenceValue("weekly_report_dow", 0)).toBe("Sunday");
    expect(formatCadenceValue("weekly_report_dow", null)).toBe("—");
    expect(formatCadenceValue("contact_floor_days", 0)).toBe("0");
    expect(formatCadenceValue("label", "Private Pay")).toBe("Private Pay");
  });

  it("names its fields", () => {
    expect(cadenceFieldLabel("contact_floor_days")).toBe("Contact floor");
    expect(cadenceFieldLabel("mystery")).toBe("mystery");
  });
});
