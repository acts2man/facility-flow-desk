// Per-shift guards and sweep-window arithmetic for the timesheet-link issuer,
// kept pure and dependency-free so the repo's vitest suite can exercise them
// without a Deno runtime, a Supabase client or a live Resend key. See
// src/lib/__tests__/timesheetLinkGuards.test.js and
// src/lib/__tests__/timesheetCatchUpFloor.test.js.
//
// ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
// Between 2026-08-05 16:00 and 2026-08-10 08:24 the hourly issuer minted 16–17
// timesheet_link rows for each of eight shifts — 122 rows in total, every one
// with sent_at NULL, so four caregivers had no usable link for their 08/06 and
// 08/07 shifts during payout week.
//
// The loop was: the send fails -> the just-created row is set to 'revoked' ->
// the existence check only looked for status IN ('issued','used') -> the next
// hourly run sees no link and inserts another. Nothing capped it and nothing
// said a word. These three guards close that loop.

// No shift legitimately needs more than a couple of link rows. Three is the
// backstop for whatever the two guards below fail to anticipate: past it the
// issuer stops inserting and says so out loud rather than grinding all night.
export const MAX_LINKS_PER_SHIFT = 3;

export type LinkRow = {
  id?: string;
  status?: string | null;
  sent_at?: string | null;
  valid_until?: string | null;
};

// A timesheet_link timestamptz as an instant. PostgREST returns an offset
// ("2026-08-31T07:00:00+00:00"), but a bare timestamp is read as UTC rather than
// as the runtime's local zone — the same normalisation lib/schedulingIssues.js
// uses. NaN when there is nothing to read.
const instantOf = (ts: string | null | undefined): number => {
  if (!ts) return NaN;
  const s = String(ts);
  return new Date(/[Zz]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`).getTime();
};

// Has this row's valid_until gone by? UNKNOWN IS NOT LAPSED: a row whose
// valid_until is absent or unparseable answers false, so expiry can only ever
// KILL a link we can see has died, never resurrect the need for one on a row we
// failed to read. valid_until is NOT NULL in the table, so absent means the
// caller did not select the column — a bug that must not become a re-mint.
export const hasLapsed = (l: LinkRow, nowMs: number = Date.now()): boolean => {
  const t = instantOf(l?.valid_until);
  return !Number.isNaN(t) && t <= nowMs;
};

// A row that was successfully minted, has not been explicitly taken away, and
// CAN STILL BE USED.
//
// ── WHY valid_until IS TESTED HERE ──────────────────────────────────────────
// Nothing in the system flips a link's status when its date passes, so a lapsed
// row sits at 'issued' forever. This predicate used to read status alone, so
// that dead row answered "this shift already has a link" and the hourly issuer
// refused to mint the replacement — and so did the office's Resend button, which
// runs through the same guard. Measured on production 2026-09-02: 114 of the 218
// rows at status 'issued' had a valid_until in the past. timesheet-portal rejects
// every one of them (`now > valid_until`), so those caregivers held a link that
// could not open and could not be replaced. No error, no alert.
//
// 'used' IS THE ONE STATUS EXPIRY DOES NOT KILL, deliberately. It is not a link
// waiting to be used; it is a submission that already happened, and a shift with
// one needs no replacement ever. 999 'used' rows are past their valid_until
// today; making expiry outrank that status would offer every one of them back to
// the issuer as "no link here" — the run-away shape this file exists to prevent,
// and it would also un-prune them from the catch-up sweep's bulk filter.
//
// 'expired' stays in the live set for a row whose date has NOT actually passed:
// the status is a label, valid_until is the fact, and a mislabelled but still-
// valid link is a re-send, not a re-mint. (No row carries this status today.)
//
// Note what is still NOT tested here: sent_at. A row sitting at 'issued' with a
// NULL sent_at is a link this job created and is on the hook for; treating it as
// absent is precisely how the August run-away began.
export const isLiveLink = (l: LinkRow, nowMs: number = Date.now()): boolean => {
  if (l?.status === "used") return true;
  const statusIsLive = l?.status === "issued" || l?.status === "expired";
  return statusIsLive && !hasLapsed(l, nowMs);
};

// The signature of a FAILED SEND, in the shape production already stores it:
// status 'revoked' with sent_at still NULL — 122 such rows exist. There is
// deliberately no new status value: 'failed' is not permitted by
// timesheet_link_status_chk, and every consumer in the codebase already reads
// revoked-and-never-sent as "the caregiver received nothing" (see
// schedulingIssues.linkIsLive, timesheetsData.pickLink / linkState,
// timecardReject, timesheet-portal).
export const isFailedSend = (l: LinkRow): boolean =>
  l?.status === "revoked" && !l?.sent_at;

// The OTHER kind of revoke — a link that reached the caregiver and was then
// taken away on purpose (the timecard-rejection flow does this; 20 such rows
// exist). It must keep behaving as it always has: it does not block a fresh
// attempt, because a fresh link is exactly what the reject flow wants next.
export const isDeliberateRevoke = (l: LinkRow): boolean =>
  l?.status === "revoked" && !!l?.sent_at;

export type IssueDecision =
  | { ok: true }
  | { ok: false; reason: string; extra: Record<string, unknown> };

// Decide whether the issuer may insert a new timesheet_link row for one shift.
//
// `automatic` is true only for the unattended hourly sweep (the ±30-min window
// pass and the catch-up pass). It is false for every human-named send — the
// targeted { assignment_id } call and the explicit only_shift_ids call.
//
// That split is deliberate and load-bearing. The eight run-away shifts each
// carried SIXTEEN rows by the time they were noticed; a ceiling or a
// failed-send block applied to the targeted path would have blocked the one
// call that actually delivered them. A human naming a single shift is the
// recovery mechanism, so it is never fenced off by guards that exist to stop an
// unattended loop.
//
// `nowMs` is the clock the live/lapsed split is measured against. It defaults to
// Date.now() so the pure tests stay pure, but every caller inside the issuer
// passes the run's own `now` — the same instant that stamps valid_from and every
// row in timesheet_link_run — so one sweep cannot classify two shifts against two
// different clocks. It is an INSTANT comparison against a timestamptz; there is
// no calendar date here and therefore no timezone to get wrong (contrast
// todayPT/ptMidnightUtcIso below, which do handle Pacific calendar dates).
export function decideIssue(
  rows: LinkRow[] | null | undefined,
  opts: { automatic: boolean; nowMs?: number },
): IssueDecision {
  const all = (rows ?? []).filter(Boolean) as LinkRow[];
  const nowMs = opts.nowMs ?? Date.now();

  // 1. A live row means this shift already has its link. Applies to EVERY path,
  //    unattended or human — this is the original guard, now honest about
  //    sent_at, about 'expired', and about valid_until.
  const live = all.find((l) => isLiveLink(l, nowMs));
  if (live) {
    return {
      ok: false,
      reason: "link_exists",
      extra: { link_status: live.status, sent: !!live.sent_at },
    };
  }

  // 1b. Every row this shift holds is dead — including, now, rows that merely
  //     LAPSED rather than being revoked. Nothing below distinguishes those from
  //     "no rows at all", which is correct: the caregiver has no working link
  //     either way, and a replacement is the only thing that helps her.

  // 2. The hard ceiling, checked before the failed-send guard so a shift that
  //    is already deep in a loop reports the loop rather than its last symptom.
  if (opts.automatic && all.length >= MAX_LINKS_PER_SHIFT) {
    return {
      ok: false,
      reason: "link_ceiling_reached",
      extra: { existing_rows: all.length, ceiling: MAX_LINKS_PER_SHIFT },
    };
  }

  // 3. A previous send for this shift failed. The row is the record of that
  //    attempt; minting a second one buys nothing and is how 122 rows happened.
  //    The system_alert raised alongside it is what gets this shift fixed, via
  //    the targeted path — which this guard does not touch.
  const failed = all.filter(isFailedSend);
  if (opts.automatic && failed.length > 0) {
    return {
      ok: false,
      reason: "send_previously_failed",
      extra: { failed_attempts: failed.length },
    };
  }

  return { ok: true };
}

// ── THE CATCH-UP SWEEP FLOOR ────────────────────────────────────────────────
// Deno and Postgres both run in UTC. pay_period.period_start / period_end and
// schedule_assignment.service_date are PACIFIC calendar dates; shift_start is a
// timestamptz. Comparing the two needs a real Pacific-to-UTC conversion, never a
// `.toISOString().slice(0, 10)` — see rule 10 in CLAUDE.md.

export const PT_TZ = "America/Los_Angeles";

// Today's Pacific calendar date, YYYY-MM-DD.
export const todayPT = (at: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: PT_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

// The UTC instant of 00:00 Pacific on a YYYY-MM-DD Pacific calendar date.
//
// The offset is read off the zone itself — probe noon UTC on that date and see
// what hour Pacific calls it (PDT → 05, so offset 7; PST → 04, so offset 8) —
// rather than hardcoding -07:00 or -08:00, either of which is wrong for half the
// year.
//
// One extra hour is then subtracted. On the two DST switch days the noon-UTC
// probe can sit on the far side of the change from midnight, so the computed
// offset can be off by an hour either way. An hour EARLY is harmless: this is
// only ever a query floor, and every shift it sweeps is re-gated by its own
// service_date against pay_period before a link is issued. An hour LATE would
// silently drop a shift, which is the entire class of bug this exists to end.
export function ptMidnightUtcIso(ymd: string): string {
  const probe = new Date(`${ymd}T12:00:00Z`);
  const hour = new Intl.DateTimeFormat("en-US", { timeZone: PT_TZ, hour: "2-digit", hour12: false })
    .formatToParts(probe).find((p) => p.type === "hour")?.value;
  const offsetHours = 12 - Number(hour ?? "5"); // 7 during PDT, 8 during PST
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + (offsetHours - 1) * 3600_000).toISOString();
}

export type PayPeriodRow = {
  period_start?: string | null;
  period_end?: string | null;
  status?: string | null;
};

export type CatchUpFloor = {
  floorIso: string;
  source: "open_period_start" | "now";
  period: { period_start: string; period_end: string } | null;
};

// Where the catch-up sweep starts looking.
//
// The floor used to be `now`, which is why a shift added to the board after its
// start time had already passed was invisible forever — the caregiver got no link
// and showed up as a permanent phantom "missing timesheet". It is now the START of
// the OPEN pay period containing today, read from pay_period rather than
// hardcoded as "14 days": the period length is the database's to decide, and a
// link is worthless outside the period it belongs to anyway.
//
// NO OPEN PERIOD → THE FLOOR STAYS AT `now`. A widened floor with nothing bounding
// it below would reach back into locked periods; the per-shift open-period gate
// would then reject every row it swept, which is a great deal of work to skip. A
// period row whose status is anything but 'open' is treated the same as no period.
export function catchUpFloor(
  period: PayPeriodRow | null | undefined,
  nowIso: string,
): CatchUpFloor {
  const start = period?.period_start;
  const end = period?.period_end;
  const open = (period?.status ?? "open") === "open";
  if (!period || !start || !end || !open) {
    return { floorIso: nowIso, source: "now", period: null };
  }
  return {
    floorIso: ptMidnightUtcIso(start),
    source: "open_period_start",
    period: { period_start: start, period_end: end },
  };
}
