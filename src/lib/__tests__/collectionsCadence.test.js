import { describe, it, expect } from "vitest";
import {
  addDaysISO,
  diffDaysISO,
  dowOfISO,
  indexCadenceByTrack,
  resolveTrack,
  collectionsDueDateOf,
  isWorkableInvoice,
  summarizeInvoices,
  ladderOffsets,
  nextCadenceDate,
  preDueStatus,
  buildWorklistItem,
  partitionWorklist,
  worklistProgress,
  isWeeklyReportDay,
  BUCKET_OVERDUE,
  BUCKET_DUE_SOON,
  BUCKET_MASTERCARE,
  BUCKET_SCHEDULED,
  BUCKET_EXCLUDED,
} from "@/lib/collectionsCadence";

// The five live rows of public.collections_cadence, verbatim.
const CADENCE_ROWS = [
  { track: "private_pay",  label: "Private Pay",              sort_order: 10, pre_due_days: [7, 3, 1], post_due_days: [1, 7, 14, 30], repeat_interval_days: 14, contact_floor_days: 0,  weekly_report_dow: null, age_by_due_date: true,  enabled: true },
  { track: "program_fast", label: "Program payers - fast",    sort_order: 20, pre_due_days: null,      post_due_days: [14],           repeat_interval_days: 14, contact_floor_days: 14, weekly_report_dow: null, age_by_due_date: true,  enabled: true },
  { track: "program_slow", label: "Program payers - claims",  sort_order: 30, pre_due_days: null,      post_due_days: [45],           repeat_interval_days: 14, contact_floor_days: 45, weekly_report_dow: null, age_by_due_date: true,  enabled: true },
  { track: "mastercare",   label: "MasterCare",               sort_order: 40, pre_due_days: null,      post_due_days: [45],           repeat_interval_days: 14, contact_floor_days: 45, weekly_report_dow: 5,    age_by_due_date: false, enabled: true },
  { track: "excluded",     label: "Not collected",            sort_order: 90, pre_due_days: null,      post_due_days: null,           repeat_interval_days: null, contact_floor_days: 0, weekly_report_dow: null, age_by_due_date: true, enabled: true },
];

const BY_TRACK = indexCadenceByTrack(CADENCE_ROWS);

const ALIASES = {
  "pa-pp":  { id: "pa-pp",  canonical: "private_pay",            collections_track: "private_pay",  payment_terms_days: 0,  grace_period_days: 5 },
  "pa-kai": { id: "pa-kai", canonical: "kaiser",                 collections_track: "program_slow", payment_terms_days: 30, grace_period_days: 5 },
  "pa-mc":  { id: "pa-mc",  canonical: "mastercare_recuperative", collections_track: "mastercare",  payment_terms_days: null, grace_period_days: 5 },
  "pa-chr": { id: "pa-chr", canonical: "charity_subsidy",        collections_track: "excluded",     payment_terms_days: 30, grace_period_days: 5 },
};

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

  it("reports day of week the way weekly_report_dow does (0=Sun, 5=Fri)", () => {
    expect(dowOfISO("2026-09-04")).toBe(5); // a Friday
    expect(dowOfISO("2026-09-02")).toBe(3); // a Wednesday
  });
});

describe("indexCadenceByTrack", () => {
  it("keys by track and drops disabled rows", () => {
    expect(Object.keys(BY_TRACK).sort()).toEqual([
      "excluded", "mastercare", "private_pay", "program_fast", "program_slow",
    ]);
  });

  it("skips a disabled row rather than letting it shadow the enabled one", () => {
    const withDisabled = indexCadenceByTrack([
      ...CADENCE_ROWS,
      { track: "private_pay", enabled: false, post_due_days: [999] },
    ]);
    expect(withDisabled.private_pay.post_due_days).toEqual([1, 7, 14, 30]);
  });

  it("omits a track whose only row is disabled", () => {
    expect(indexCadenceByTrack([{ track: "mastercare", enabled: false }]).mastercare).toBeUndefined();
  });
});

describe("resolveTrack", () => {
  it("reads the track off the case's payer alias", () => {
    expect(resolveTrack({ payer_alias_id: "pa-kai" }, ALIASES)).toEqual({
      track: "program_slow", trackFallback: false,
    });
  });

  it("falls back to private pay and FLAGS it when the payer has no track", () => {
    // Five open cases today carry no payer_alias_id. Dropping them would hide
    // real money; pretending they are Private Pay would be a lie. Both.
    expect(resolveTrack({ payer_alias_id: null }, ALIASES)).toEqual({
      track: "private_pay", trackFallback: true,
    });
    expect(resolveTrack({ payer_alias_id: "pa-unknown" }, ALIASES)).toEqual({
      track: "private_pay", trackFallback: true,
    });
  });
});

describe("collectionsDueDateOf — mirrors the get_collection_case_invoices RPC", () => {
  it("uses explicit invoice terms first", () => {
    expect(collectionsDueDateOf({ date: "2026-06-01", terms: "net_15" }, ALIASES["pa-kai"]))
      .toBe("2026-06-21"); // 15 + 5 grace
  });

  it("special-cases a recuperative payer at net 45", () => {
    expect(collectionsDueDateOf({ date: "2026-06-01" }, ALIASES["pa-mc"]))
      .toBe("2026-07-21"); // 45 + 5 grace
  });

  it("uses the alias's payment_terms_days when there are no invoice terms", () => {
    expect(collectionsDueDateOf({ date: "2026-06-01" }, ALIASES["pa-kai"]))
      .toBe("2026-07-06"); // 30 + 5
  });

  it("defaults to net 30 + 5 days grace with no alias at all", () => {
    expect(collectionsDueDateOf({ date: "2026-06-01" }, null)).toBe("2026-07-06");
  });

  it("returns null for an invoice with no issue date", () => {
    expect(collectionsDueDateOf({ date: null }, ALIASES["pa-pp"])).toBeNull();
  });
});

describe("isWorkableInvoice", () => {
  const today = "2026-09-02";
  const base = { balance: 100, status: "open", invoice_type: "recurring" };

  it("accepts an open invoice with a balance", () => {
    expect(isWorkableInvoice(base, today)).toBe(true);
  });

  it("rejects paid, void, credit memos, zero balances and soft deletes", () => {
    expect(isWorkableInvoice({ ...base, status: "paid" }, today)).toBe(false);
    expect(isWorkableInvoice({ ...base, status: "void" }, today)).toBe(false);
    expect(isWorkableInvoice({ ...base, invoice_type: "credit_memo" }, today)).toBe(false);
    expect(isWorkableInvoice({ ...base, balance: 0 }, today)).toBe(false);
    expect(isWorkableInvoice({ ...base, is_soft_deleted: true }, today)).toBe(false);
  });

  it("excludes an invoice under an ACTIVE collections hold, and re-includes it once the hold lapses", () => {
    expect(isWorkableInvoice({ ...base, collections_hold_until: "2026-09-10" }, today)).toBe(false);
    expect(isWorkableInvoice({ ...base, collections_hold_until: "2026-09-01" }, today)).toBe(true);
  });
});

describe("summarizeInvoices", () => {
  const today = "2026-09-02";

  it("separates the OLDEST past-due invoice from the NEXT upcoming one", () => {
    // A resident can be late on one month and have the next coming due — the
    // post-due ladder reads the first, the pre-due ladder the second.
    const s = summarizeInvoices(
      [
        { payer_alias_id: "pa-pp", date: "2026-07-01", balance: 500, status: "open", period_start: "2026-07-01", period_end: "2026-07-31" },
        { payer_alias_id: "pa-pp", date: "2026-08-30", balance: 700, status: "open", period_start: "2026-09-01", period_end: "2026-09-30" },
      ],
      ALIASES,
      today
    );
    expect(s.openCount).toBe(2);
    expect(s.balance).toBe(1200);
    expect(s.oldestCollectionsDue).toBe("2026-07-06"); // Jul 1 + 0 terms + 5 grace
    expect(s.nextUpcomingDue).toBe("2026-09-04");      // Aug 30 + 0 + 5
    expect(s.oldestPeriodStart).toBe("2026-07-01");
    expect(s.oldestPeriodEnd).toBe("2026-07-31");
    // The upcoming period is tracked separately so a "due soon" row can name
    // the period about to come due instead of showing nothing.
    expect(s.nextPeriodStart).toBe("2026-09-01");
    expect(s.nextPeriodEnd).toBe("2026-09-30");
    expect(s.daysOverdue).toBe(58);
  });

  it("counts nothing overdue when every invoice is still inside terms", () => {
    const s = summarizeInvoices(
      [{ payer_alias_id: "pa-pp", date: "2026-09-01", balance: 400, status: "open" }],
      ALIASES,
      today
    );
    expect(s.oldestCollectionsDue).toBeNull();
    expect(s.nextUpcomingDue).toBe("2026-09-06");
    expect(s.daysOverdue).toBe(0);
  });
});

describe("ladderOffsets", () => {
  it("private pay: the fixed rungs then a 14-day repeat", () => {
    expect(ladderOffsets(BY_TRACK.private_pay, 60)).toEqual([1, 7, 14, 30, 44, 58]);
  });

  it("mastercare / program_slow: nothing before the 45-day floor", () => {
    expect(ladderOffsets(BY_TRACK.mastercare, 80)).toEqual([45, 59, 73]);
    expect(ladderOffsets(BY_TRACK.program_slow, 60)).toEqual([45, 59]);
  });

  it("program_fast starts at its floor of 14", () => {
    expect(ladderOffsets(BY_TRACK.program_fast, 45)).toEqual([14, 28, 42]);
  });

  it("cannot spin on a malformed row with a zero repeat interval", () => {
    expect(ladderOffsets({ post_due_days: [5], repeat_interval_days: 0, contact_floor_days: 0 }, 9999))
      .toEqual([5]);
  });
});

describe("nextCadenceDate", () => {
  const today = "2026-09-02";

  it("RULE 1 — an operator-set follow-up outranks the ladder entirely", () => {
    const r = nextCadenceDate({
      collectionCase: { next_follow_up_date: "2026-09-20", last_attempt_date: "2026-08-01" },
      cadence: BY_TRACK.private_pay,
      oldestCollectionsDue: "2026-05-01", // 124 days overdue and still held
      today,
    });
    expect(r).toEqual({ date: "2026-09-20", source: "manual", stepDays: null });
  });

  it("RULE 2 — a program payer inside its floor is not actionable yet", () => {
    // Kaiser 20 days past due is a normal claims cycle, not a delinquency.
    const r = nextCadenceDate({
      collectionCase: { next_follow_up_date: null, last_attempt_date: null },
      cadence: BY_TRACK.program_slow,
      oldestCollectionsDue: "2026-08-13", // 20 days
      today,
    });
    expect(r.source).toBe("floor");
    expect(r.date).toBe("2026-09-27"); // Aug 13 + 45
    expect(r.date > today).toBe(true);
  });

  it("fires the first private-pay rung the day after collections due", () => {
    const r = nextCadenceDate({
      collectionCase: { next_follow_up_date: null, last_attempt_date: null },
      cadence: BY_TRACK.private_pay,
      oldestCollectionsDue: "2026-09-01",
      today,
    });
    expect(r).toEqual({ date: "2026-09-02", source: "ladder", stepDays: 1 });
  });

  it("advances past every rung already answered by a logged contact", () => {
    // Due Aug 1; rungs land Aug 2 / 8 / 15 / 31. A contact on Aug 20 answers
    // the first three, so the next one owed is Aug 31.
    const r = nextCadenceDate({
      collectionCase: { next_follow_up_date: null, last_attempt_date: "2026-08-20" },
      cadence: BY_TRACK.private_pay,
      oldestCollectionsDue: "2026-08-01",
      today,
    });
    expect(r.date).toBe("2026-08-31");
    expect(r.stepDays).toBe(30);
  });

  it("keeps repeating every 14 days once the fixed rungs run out", () => {
    const r = nextCadenceDate({
      collectionCase: { next_follow_up_date: null, last_attempt_date: "2026-08-31" },
      cadence: BY_TRACK.private_pay,
      oldestCollectionsDue: "2026-08-01",
      today,
    });
    expect(r.date).toBe("2026-09-14"); // Aug 1 + 44
  });

  it("has no cadence date when nothing is past due", () => {
    expect(nextCadenceDate({
      collectionCase: {},
      cadence: BY_TRACK.private_pay,
      oldestCollectionsDue: null,
      today,
    })).toEqual({ date: null, source: null, stepDays: null });
  });
});

describe("preDueStatus — the 7/3/1 ladder", () => {
  const today = "2026-09-02";

  it("lights the tightest rung reached", () => {
    expect(preDueStatus({ cadence: BY_TRACK.private_pay, nextUpcomingDue: "2026-09-09", today }))
      .toMatchObject({ active: true, daysUntilDue: 7, rung: 7 });
    expect(preDueStatus({ cadence: BY_TRACK.private_pay, nextUpcomingDue: "2026-09-05", today }))
      .toMatchObject({ active: true, daysUntilDue: 3, rung: 3 });
    expect(preDueStatus({ cadence: BY_TRACK.private_pay, nextUpcomingDue: "2026-09-02", today }))
      .toMatchObject({ active: true, daysUntilDue: 0, rung: 1 });
  });

  it("is inactive outside the window and for a track with no pre-due ladder", () => {
    expect(preDueStatus({ cadence: BY_TRACK.private_pay, nextUpcomingDue: "2026-09-20", today }).active).toBe(false);
    expect(preDueStatus({ cadence: BY_TRACK.mastercare, nextUpcomingDue: "2026-09-03", today }).active).toBe(false);
  });
});

describe("buildWorklistItem + partitionWorklist", () => {
  const today = "2026-09-02";

  const make = (overrides, invoices, ptps = []) =>
    buildWorklistItem({
      collectionCase: {
        id: "c1", resident_id: "r1", status: "active", balance_due: 1000,
        next_follow_up_date: null, last_attempt_date: null, aging_bucket: "31-60",
        ...overrides,
      },
      aliasById: ALIASES,
      cadenceByTrack: BY_TRACK,
      invoices,
      ptps,
      today,
    });

  it("puts a past-due private pay case in Overdue reminders", () => {
    const item = make({ payer_alias_id: "pa-pp" }, [
      { payer_alias_id: "pa-pp", date: "2026-07-01", balance: 1000, status: "open" },
    ]);
    expect(item.bucket).toBe(BUCKET_OVERDUE);
    expect(item.cadenceDue).toBe(true);
    expect(item.agesByDueDate).toBe(true);
  });

  it("puts a private pay case inside its pre-due window in Due soon", () => {
    const item = make({ payer_alias_id: "pa-pp" }, [
      { payer_alias_id: "pa-pp", date: "2026-08-31", balance: 1000, status: "open" },
    ]);
    expect(item.bucket).toBe(BUCKET_DUE_SOON);
    expect(item.preDue.active).toBe(true);
    expect(item.preDue.rungs).toEqual([7, 3, 1]);
  });

  it("routes MasterCare to its own section and marks it as NOT aged by due date", () => {
    const item = make({ payer_alias_id: "pa-mc", aging_bucket: "91-120" }, [
      { payer_alias_id: "pa-mc", date: "2026-05-01", balance: 5000, status: "open" },
    ]);
    expect(item.bucket).toBe(BUCKET_MASTERCARE);
    // The aging bucket is still on the record; the flag is what stops the UI
    // rendering it.
    expect(item.agesByDueDate).toBe(false);
  });

  it("drops an excluded payer (charity) from every section", () => {
    const item = make({ payer_alias_id: "pa-chr" }, [
      { payer_alias_id: "pa-chr", date: "2026-01-01", balance: 9999, status: "open" },
    ]);
    expect(item.bucket).toBe(BUCKET_EXCLUDED);
    const parts = partitionWorklist([item]);
    expect(parts.overdue).toHaveLength(0);
    expect(parts.dueSoon).toHaveLength(0);
    expect(parts.mastercare).toHaveLength(0);
    expect(parts.scheduled).toHaveLength(0);
  });

  it("holds a case with a future follow-up out of today's list, however overdue", () => {
    const item = make({ payer_alias_id: "pa-pp", next_follow_up_date: "2026-10-01" }, [
      { payer_alias_id: "pa-pp", date: "2026-01-01", balance: 20000, status: "open" },
    ]);
    expect(item.bucket).toBe(BUCKET_SCHEDULED);
    expect(item.cadenceSource).toBe("manual");
  });

  it("surfaces an active promise to pay and a broken one", () => {
    const item = make({ payer_alias_id: "pa-pp" },
      [{ payer_alias_id: "pa-pp", date: "2026-07-01", balance: 1000, status: "open" }],
      [{ id: "p1", status: "pending", amount: 500 }, { id: "p2", status: "broken", amount: 300 }]
    );
    expect(item.activePTP.id).toBe("p1");
    expect(item.brokenPTP).toBe(true);
  });

  it("orders overdue rows by cadence date, oldest first", () => {
    const older = make({ id: "old", payer_alias_id: "pa-pp" }, [
      { payer_alias_id: "pa-pp", date: "2026-06-01", balance: 100, status: "open" },
    ]);
    const newer = make({ id: "new", payer_alias_id: "pa-pp" }, [
      { payer_alias_id: "pa-pp", date: "2026-08-01", balance: 9000, status: "open" },
    ]);
    const parts = partitionWorklist([newer, older]);
    expect(parts.overdue.map((i) => i.id)).toEqual(["old", "new"]);
  });
});

describe("worklistProgress", () => {
  const item = (over) => ({ workedToday: false, cadenceDue: false, bucket: BUCKET_SCHEDULED, ...over });

  it("counts today's list as work remaining plus work already done", () => {
    const p = worklistProgress({
      overdue: [item({ cadenceDue: true, bucket: BUCKET_OVERDUE }), item({ cadenceDue: true, bucket: BUCKET_OVERDUE, workedToday: true })],
      dueSoon: [item({ bucket: BUCKET_DUE_SOON })],
      mastercare: [],
      scheduled: [],
    });
    expect(p).toMatchObject({ needsActionCount: 2, doneCount: 1, total: 3, allClear: false });
    expect(p.pct).toBe(33);
  });

  it("is all-clear, at 100%, when nothing needs action", () => {
    const p = worklistProgress({ overdue: [], dueSoon: [], mastercare: [], scheduled: [] });
    expect(p).toMatchObject({ needsActionCount: 0, doneCount: 0, total: 0, pct: 100, allClear: true });
  });

  it("does not run backwards as cases are worked — the denominator is stable", () => {
    const before = worklistProgress({
      overdue: [item({ cadenceDue: true }), item({ cadenceDue: true })], dueSoon: [], mastercare: [], scheduled: [],
    });
    const after = worklistProgress({
      overdue: [item({ cadenceDue: true }), item({ cadenceDue: true, workedToday: true })], dueSoon: [], mastercare: [], scheduled: [],
    });
    expect(before.total).toBe(after.total);
    expect(after.doneCount).toBeGreaterThan(before.doneCount);
  });
});

describe("isWeeklyReportDay", () => {
  it("is true only on the track's batch day (MasterCare = Friday)", () => {
    expect(isWeeklyReportDay(BY_TRACK.mastercare, "2026-09-04")).toBe(true);  // Friday
    expect(isWeeklyReportDay(BY_TRACK.mastercare, "2026-09-02")).toBe(false); // Wednesday
  });

  it("is false for a track with no weekly batch", () => {
    expect(isWeeklyReportDay(BY_TRACK.private_pay, "2026-09-04")).toBe(false);
  });
});
