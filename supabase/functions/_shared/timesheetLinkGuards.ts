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
  // Written by enforce_timesheet_link_grace() on insert — the LATER of
  // shift_end + 24 h and the open pay period's lock_at. It is the only recorded
  // fact about when a link dies; nothing ever moves `status` to 'expired' (the
  // whole table holds zero such rows), so a lapsed link sits at 'issued' for
  // ever. Any predicate that wants to know whether a link still WORKS has to
  // read this, not status. Callers must select it — see isUsableLink.
  valid_until?: string | null;
};

// A row that was successfully minted and has not been explicitly taken away.
// 'expired' counts as live: it WAS live once, and the remedy for an expired
// link is a deliberate re-issue, never a silent hourly re-mint.
//
// Note what is NOT tested here: sent_at. A row sitting at 'issued' with a NULL
// sent_at is a link this job created and is on the hook for; treating it as
// absent is precisely how the run-away began.
export const isLiveLink = (l: LinkRow): boolean =>
  l?.status === "issued" || l?.status === "used" || l?.status === "expired";

// A link the caregiver could ACTUALLY USE right now — status plus the clock.
//
// isLiveLink above answers a different question: "did this job already mint a
// row here?" That is the right question for the unattended hourly sweep, and it
// must stay date-blind, because a lapsed row is precisely what the sweep must
// not re-mint sixteen times. It is the WRONG question for a human pressing
// Resend, who is asking "does this caregiver hold a working link?" — and for
// whom the honest answer to a link that died on Friday is no.
//
// The difference only bites in the gap between the open period's lock_at passing
// and the period actually being closed. Before lock_at every link is genuinely
// live; after the period closes the period_closed guard takes over. In between —
// 114 rows sat here on 2026-09-02, and the current period's lock_at is Friday
// 2026-09-06 06:59 PT — every link is dead, still reads 'issued', and the resend
// that would fix it was refused as "a link was already issued for this shift".
//
// 'used' is usable regardless of the date: a submission happened, and the
// already_submitted guard downstream owns that case. Saying "not usable" here
// would hand a second link to somebody who already submitted.
//
// An ABSENT or UNPARSEABLE valid_until is treated as usable — today's exact
// behaviour. This predicate only ever unblocks a send on a date it can positively
// read as past, never on a date it failed to understand.
export const isUsableLink = (l: LinkRow, nowIso: string): boolean => {
  if (l?.status !== "issued" && l?.status !== "used") return false;
  if (l.status === "used") return true;
  if (!l.valid_until) return true;
  const until = Date.parse(l.valid_until);
  const now = Date.parse(nowIso);
  if (Number.isNaN(until) || Number.isNaN(now)) return true;
  return until > now;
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
// `nowIso` is the clock guard 1 reads on the HUMAN path, passed in rather than
// taken from Date.now() inside so this function stays pure and the vitest suite
// stays deterministic. It is optional only so that a caller with no opinion about
// the clock keeps today's exact behaviour (see guard 1); the issuer always
// passes it.
export function decideIssue(
  rows: LinkRow[] | null | undefined,
  opts: { automatic: boolean; nowIso?: string },
): IssueDecision {
  const all = (rows ?? []).filter(Boolean) as LinkRow[];

  // 1. Does this shift already have its link? The two paths ask that question
  //    differently ON PURPOSE, and the difference is the whole point of this
  //    guard:
  //
  //      AUTOMATIC (hourly sweep) → isLiveLink, date-blind. A lapsed row still
  //        blocks. It has to: a not-live row is exactly what let the issuer
  //        re-mint 122 rows across eight shifts in August, and "the link died"
  //        is never a reason for an unattended job to silently mint another.
  //
  //      HUMAN (targeted { assignment_id } / only_shift_ids) → isUsableLink,
  //        which reads valid_until. A human pressing Resend for a caregiver
  //        whose link lapsed is the REMEDY, and answering "a link was already
  //        issued for this shift" refuses the one action that fixes the problem,
  //        citing the problem.
  //
  //    Guards 2 and 3 below are unchanged, and remain automatic-only.
  //
  //    With no nowIso supplied there is no clock to judge a date against, so the
  //    human path falls back to isLiveLink — today's behaviour exactly, never a
  //    surprise unblock from a missing argument.
  const live = (opts.automatic || !opts.nowIso)
    ? all.find(isLiveLink)
    : all.find((l) => isUsableLink(l, opts.nowIso as string));
  if (live) {
    return {
      ok: false,
      reason: "link_exists",
      extra: { link_status: live.status, sent: !!live.sent_at },
    };
  }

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

// ── THE IDENTITY GUARD ──────────────────────────────────────────────────────
// A timesheet_link stores its OWN staff_id, facility_id and llc_id — a SNAPSHOT
// of the schedule_assignment taken the moment the link was minted. Nothing in the
// row keeps that snapshot in step with the board afterwards.
//
// Measured on production 2026-09-19: 65 links disagree with the schedule_assignment
// they point at, and ALL 65 were correct when they were written — every one has a
// staff_id/facility_id change on its assignment in audit_log dated AFTER the link's
// created_at. The issuer never crossed a pair; the board moved underneath the link.
//
// Two places have to ask the same question, so it is answered once here:
//   • the issuer, immediately before INSERT, so a reassignment landing mid-loop
//     cannot be baked into a new row;
//   • the portal, at SUBMIT, so a caregiver holding a stale token cannot file a
//     time report for a shift that is no longer theirs.
// public.enforce_timesheet_link_identity() is the third and final answer, at the
// database, where nothing can route around it.
//
// Returns the FIRST field that disagrees, or null when the link still matches.
// A missing value on either side counts as a mismatch: an unknown identity is not
// a verified one, and this guard only ever refuses a write.
export type LinkIdentity = {
  staff_id?: string | null;
  facility_id?: string | null;
  llc_id?: string | null;
};

export function linkIdentityMismatch(
  link: LinkIdentity | null | undefined,
  shift: LinkIdentity | null | undefined,
): "staff" | "facility" | "llc" | null {
  if (!link || !shift) return "staff";
  if ((link.staff_id ?? null) !== (shift.staff_id ?? null)) return "staff";
  if ((link.facility_id ?? null) !== (shift.facility_id ?? null)) return "facility";
  // llc_id is only compared when BOTH sides carry one. It is derived from the
  // facility rather than stored on schedule_assignment, so a caller that has not
  // looked the facility up has nothing to compare — and the facility check above
  // has already proved the two rows name the same home.
  if (link.llc_id != null && shift.llc_id != null && link.llc_id !== shift.llc_id) return "llc";
  return null;
}
