/**
 * MasterCare Long-Term track — the card's view model. PURE: no React, no data
 * layer, so every rule here unit-tests in node.
 *
 * WHAT THIS IS NOT. None of this is the authority. `mc_lt_track_advance`,
 * `mc_lt_record_navigator` and `mc_lt_record_decision` each re-check the same
 * rules in the database and refuse with their own sentence, and the card runs
 * their dry run before every write. The helpers below exist so the card can
 * DISABLE a button and say why in plain English instead of letting someone
 * click into a refusal. `mcLongTermTrackCard.test.js` pins each reason against
 * the migration's own text so the two cannot drift apart.
 *
 * The stage list is NOT redefined here — it comes from mcLongTermStages.js,
 * which is one of the list's only two homes (the other is SQL).
 */
import { laDateOf } from "@/lib/dateLA";
import { MAIN_STAGES, normalizeStatus } from "@/lib/assessmentPipeline";
import { STAGES, stageLabel, stageIndex, nextStage } from "@/lib/mcLongTermStages";

/** `mc_lt_track_get`'s payload, in the shape the card renders. */
export function readTrackPayload(payload) {
  const track = payload?.track || null;
  const events = Array.isArray(payload?.events) ? payload.events : [];
  return { exists: !!payload?.exists && !!track, track, events };
}

// ── stage moves ──────────────────────────────────────────────────────────────

/**
 * The one stage this track may move to, with whether it is allowed now.
 * Mirrors `mc_lt_track_advance`: forward only, exactly one stage, and reaching
 * Approved needs the payer's approval already recorded.
 * Returns null at the end of the list (nothing left to move to).
 */
import { ELIGIBILITY_PROOF_FIRST } from "@/lib/mcEligibilityProof";

export const PRE_ASSESSMENT_FIRST =
  "Finish the pre-assessment first, then check Anthem eligibility.";

/**
 * `opts.preAssessmentDone` (the lead's pre_assessment_completed_at is set): the
 * Anthem step cannot be left before the pre-assessment (owner, 2026-12-15). Left
 * out (undefined), the old behaviour holds; the database refuses either way.
 */
export function advanceOption(track, opts = {}) {
  if (!track?.stage) return null;
  const to = nextStage(track.stage);
  if (!to) return null;
  const option = { toStage: to, toLabel: stageLabel(to), label: `Move to ${stageLabel(to)}` };
  if (track.stage === "verify_eligibility" && opts.preAssessmentDone === false) {
    return { ...option, allowed: false, reason: PRE_ASSESSMENT_FIRST };
  }
  if (track.stage === "verify_eligibility" && opts.eligibilityProofDone === false) {
    return { ...option, allowed: false, reason: ELIGIBILITY_PROOF_FIRST };
  }
  // Owner request 2026-12-30: the Anthem result must be recorded as Active. `anthem_result` is always
  // present on a track the database returns (null until answered).
  if (track.stage === "verify_eligibility" && track.anthem_result !== undefined && track.anthem_result !== "active") {
    return {
      ...option,
      allowed: false,
      reason: track.anthem_result === "not_active"
        ? "Anthem is marked Not active, so this lead cannot move on. Change the result after a new check shows it is active."
        : "Mark Anthem as Active first.",
    };
  }
  if (to === "approved" && !track.wrap_approved_at) {
    return {
      ...option,
      allowed: false,
      reason: "Record the Wrap packet approval first — the Approved stage means MasterCare has approved it.",
    };
  }
  return { ...option, allowed: true, reason: null };
}

// ── decisions ────────────────────────────────────────────────────────────────

/** Button copy per decision kind, in the order the card shows them. */
export const DECISION_LABELS = Object.freeze({
  referral_accepted: "Referral accepted",
  wrap_submitted: "Wrap packet submitted",
  wrap_approved: "Wrap approved",
});

/** Which `*_at` / `*_by` pair each kind stamps. */
const DECISION_STAMPS = Object.freeze({
  referral_accepted: ["referral_accepted_at", "referral_accepted_by"],
  wrap_submitted: ["wrap_submitted_at", "wrap_submitted_by"],
  wrap_approved: ["wrap_approved_at", "wrap_approved_by"],
});

/**
 * Per kind: `{ kind, label, recordedAt, recordedBy, allowed, reason }`.
 *
 * `recordedAt` set  -> already recorded; the card shows who and when.
 * `allowed` false   -> the card disables the button and shows `reason`.
 * Mirrors `mc_lt_record_decision` exactly:
 *   referral_accepted  needs referral_sent_at (set by leaving Submit Referral Packet)
 *   wrap_submitted     only at the Submit Wrap Packet stage
 *   wrap_approved      needs wrap_submitted_at and the Navigator entered (navigator_known_at)
 */
export function decisionStates(track) {
  if (!track) return [];
  return Object.keys(DECISION_LABELS).map((kind) => {
    const [atKey, byKey] = DECISION_STAMPS[kind];
    const recordedAt = track[atKey] || null;
    const base = { kind, label: DECISION_LABELS[kind], recordedAt, recordedBy: track[byKey] || null };
    if (recordedAt) return { ...base, allowed: false, reason: null };

    if (kind === "referral_accepted" && !track.referral_sent_at) {
      return {
        ...base,
        allowed: false,
        reason: "Move the track past Submit Referral Packet first — that records the packet as sent.",
      };
    }
    if (kind === "wrap_submitted" && track.stage !== "wrap_packet") {
      return {
        ...base,
        allowed: false,
        reason: `The Wrap packet is submitted at the Submit Wrap Packet stage. This track is at ${stageLabel(track.stage)}.`,
      };
    }
    if (kind === "wrap_approved" && !track.wrap_submitted_at) {
      return { ...base, allowed: false, reason: "Record the Wrap packet as submitted first." };
    }
    if (kind === "wrap_approved" && !track.navigator_known_at) {
      return { ...base, allowed: false, reason: "Enter the MasterCare Navigator before recording the Wrap approval." };
    }
    return { ...base, allowed: true, reason: null };
  });
}

// ── navigator ────────────────────────────────────────────────────────────────

/**
 * True once the track has reached the Submit Wrap Packet stage — the point
 * `mc_lt_record_navigator` starts accepting a Navigator (owner decision).
 */
export function navigatorStageReached(track) {
  const i = stageIndex(track?.stage);
  return i >= stageIndex("wrap_packet");
}

/** The saved Navigator, or null when none has been recorded. */
export function savedNavigator(track) {
  const name = (track?.navigator_name || "").trim();
  if (!name) return null;
  return {
    name,
    phone: (track.navigator_phone || "").trim() || null,
    email: (track.navigator_email || "").trim() || null,
    knownAt: track.navigator_known_at || null,
  };
}

// ── the clock the owner asked for ────────────────────────────────────────────

/**
 * Calendar days between the Wrap packet going out and MasterCare approving it,
 * counted on PACIFIC dates (CLAUDE.md rule 10 — never a UTC ISO slice).
 * Business days are deliberately NOT used yet.
 *
 * Returns `{ submittedOn, approvedOn, days, pending }`, or null before the
 * packet was submitted. `pending` is true while the approval has not landed, in
 * which case `days` counts from submission to `asOf` (today by default).
 */
export function wrapTurnaround(track, asOf = new Date()) {
  // new Date(null) is 1970-01-01 (1969-12-31 in Pacific), so a missing timestamp must never reach laDateOf.
  const submittedOn = track?.wrap_submitted_at ? laDateOf(track.wrap_submitted_at) : null;
  if (!submittedOn) return null;
  const approvedOn = track?.wrap_approved_at ? laDateOf(track.wrap_approved_at) : null;
  const endOn = approvedOn || laDateOf(asOf);
  if (!endOn) return null;
  return {
    submittedOn,
    approvedOn,
    days: calendarDaysBetween(submittedOn, endOn),
    pending: !approvedOn,
  };
}

/** Whole days between two 'YYYY-MM-DD' Pacific dates, never negative. */
export function calendarDaysBetween(fromDate, toDate) {
  if (!fromDate || !toDate) return null;
  const a = Date.UTC(+fromDate.slice(0, 4), +fromDate.slice(5, 7) - 1, +fromDate.slice(8, 10));
  const b = Date.UTC(+toDate.slice(0, 4), +toDate.slice(5, 7) - 1, +toDate.slice(8, 10));
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.max(0, Math.round((b - a) / 86400000));
}

// ── display ──────────────────────────────────────────────────────────────────

/**
 * A stored timestamptz as Pacific wall-clock text, e.g. "Nov 18, 2026, 10:14 AM".
 * Uses the repo's timestamp-normalisation pattern (CLAUDE.md section 15): a
 * value with no zone marker is read as UTC, which is how Postgres returns it.
 */
export function formatPacificStamp(ts) {
  if (!ts) return null;
  const raw = String(ts);
  const normalized = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
  });
}

/** "<name> on <Pacific stamp>", or just one half, or null when neither is known. */
export function whoWhen(userId, ts, names) {
  const name = (userId && names?.get?.(userId)) || (userId ? "a team member" : null);
  const when = formatPacificStamp(ts);
  if (name && when) return `${name} on ${when}`;
  return when || name || null;
}

// ── stepper ──────────────────────────────────────────────────────────────────

/**
 * One entry per stage for the stepper: whether it is done / current / ahead,
 * and the who/when stamp that belongs to completing it.
 *
 * The stamps follow the migration: leaving Verify Anthem Eligibility records
 * `eligibility_checked_*`, leaving Submit Referral Packet records
 * `referral_sent_*`, and the Submit Wrap Packet step is completed by the
 * `wrap_submitted_*` decision rather than by the stage move.
 */
const STAGE_STAMPS = Object.freeze({
  verify_eligibility: ["eligibility_checked_at", "eligibility_checked_by", "Anthem checked"],
  referral_packet: ["referral_sent_at", "referral_sent_by", "Referral packet sent"],
  wrap_packet: ["wrap_submitted_at", "wrap_submitted_by", "Wrap packet submitted"],
  approved: ["wrap_approved_at", "wrap_approved_by", "Wrap approved"],
});

export function stepperRows(track) {
  const currentIndex = stageIndex(track?.stage);
  return STAGES.map((stage, i) => {
    const [atKey, byKey, stampLabel] = STAGE_STAMPS[stage.value] || [];
    return {
      value: stage.value,
      label: stage.label,
      state: i < currentIndex ? "done" : i === currentIndex ? "current" : "ahead",
      stampLabel,
      stampedAt: (atKey && track?.[atKey]) || null,
      stampedBy: (byKey && track?.[byKey]) || null,
    };
  });
}

// ── timeline ─────────────────────────────────────────────────────────────────

/** Plain-English heading for one `mc_lt_track_event` row. */
export function eventHeading(event) {
  switch (event?.event_type) {
    case "stage_change": return "Stage moved";
    case "navigator_captured": return "Navigator recorded";
    case "followup_attempt": return "Follow-up attempt";
    case "referral_sent": return "Referral emailed";
    case "referral_accepted": return "Referral accepted";
    case "wrap_submitted": return "Wrap packet submitted";
    case "wrap_approved": return "Wrap approved";
    case "wrap_sent": return "Wrap packet emailed";
    case "anthem_result": return "Anthem check result";
    case "mc_score_completed": return "MasterCare Score completed";
    case "note": return "Note";
    default: return "Update";
  }
}

// ── next best action ─────────────────────────────────────────────────────────

/**
 * The argument `nextBestAction(lead, mcLt)` takes, built from a track.
 *
 * `isMcLt` false, or no track yet, leaves the ordinary stage action alone.
 * `waiting` is true once the Wrap packet is with MasterCare and the answer has
 * not come back — there is nothing to send then, only to chase.
 */
export function mcLtActionContext({ isMcLt, track }) {
  if (!isMcLt) return null;
  if (!track?.stage) return { isMcLt: true, stage: null, waiting: false };
  const waiting = !!track.wrap_submitted_at && !track.wrap_approved_at;
  return { isMcLt: true, stage: track.stage, waiting };
}

// ── errors ───────────────────────────────────────────────────────────────────

/**
 * The sentence to show the person. The RPCs already raise plain English
 * ("One stage at a time. From ... the next stage is ..."), so that text is
 * passed through as-is; only a bare sqlstate gets a translation. A code is
 * never shown on its own.
 */
export function explainTrackError(err) {
  // Only an actual string is used as the message. An object with a blank
  // `message` must NOT fall through to String(err), which prints
  // "[object Object]" at the person.
  const raw = typeof err === "string"
    ? err
    : err?.message || err?.error_description || err?.details || err?.error || "";
  const msg = String(typeof raw === "string" ? raw : "").trim();
  const code = String(err?.code || err?.statusCode || "");
  if (msg && !/^[0-9A-Z]{5}$/.test(msg)) return msg;
  if (code === "42501" || code === "403") return "You do not have access to the MasterCare Long-Term track.";
  if (code === "PGRST202") return "This CRM is not up to date yet — reload the page and try again.";
  return "Something went wrong. Try again.";
}

// ── the pipeline chip (PR 3) ─────────────────────────────────────────────────

/**
 * Lead statuses on which "MC-LT: not started" is NOT worth saying: the lead is
 * finished either way, so prompting someone to start a track on it is noise.
 *
 * Built from assessmentPipeline's OWN definitions rather than a second
 * hardcoded list — the terminal main stage (Placed) plus Closed – Lost. The two
 * side lanes carry the same `sideLane: true` flag and nothing distinguishes
 * Closed – Lost from On Hold – Recheck there, so that one key is named
 * explicitly. **On Hold – Recheck is deliberately NOT here**: a lead on hold is
 * still live work and still needs its track started.
 * `mcLongTermTrackPipeline.test.js` pins the resulting set exactly.
 */
export const CHIP_SUPPRESSED_LEAD_STATUSES = Object.freeze(
  new Set([...MAIN_STAGES.filter((s) => s.terminal).map((s) => s.key), "closed_lost"]),
);

/**
 * What the pipeline board / Work list should show for ONE lead. PURE, so the
 * card, the row and their tests all read the same rule.
 *
 *   isMcLt false  -> { kind: "none" }        nothing is rendered at all
 *   no entry      -> { kind: "not_started" } the lead is on MasterCare
 *                                            Long-Term but nobody has started
 *                                            its track — the quiet chip, so
 *                                            staff can see what still needs
 *                                            starting
 *               ... EXCEPT on a finished lead (Placed / Closed – Lost), which
 *                   shows NOTHING: there is nothing left to start.
 *   entry        -> { kind: "stage" }        the teal chip, naming the stage —
 *                   ALWAYS, whatever the lead's status. A placed or closed lead
 *                   that ran the track keeps its history on screen.
 *
 * `leadStatus` is `lead.status`, read ONLY to decide whether to render the
 * "not started" prompt. It is never written, and it never changes which stage
 * the chip names — the track is parallel to the pipeline, not derived from it.
 * Legacy status codes are normalised the same way the board normalises them.
 *
 * `entry` is one row of `mc_lt_track_list`. Its `stage_label` comes from the
 * database (public.mc_lt_stage_label), and stageLabel() from
 * mcLongTermStages.js is the fallback — the stage list is NOT redefined here.
 */
export function pipelineChip({ isMcLt, entry, leadStatus } = {}) {
  if (!isMcLt) return { kind: "none", text: null, title: null };
  if (!entry || !entry.stage) {
    if (CHIP_SUPPRESSED_LEAD_STATUSES.has(normalizeStatus(leadStatus))) {
      return { kind: "none", text: null, title: null };
    }
    return {
      kind: "not_started",
      text: "MC-LT: not started",
      title: "MasterCare Long-Term: the track has not been started for this lead yet. Open the lead to start it.",
    };
  }
  const label = entry.stage_label || stageLabel(entry.stage);
  return {
    kind: "stage",
    text: `MasterCare Long-Term: ${label}`,
    title: pipelineChipTitle(entry, label),
  };
}

/**
 * The chip's hover text: the stage, plus the two facts that say whether the
 * track is moving — when MasterCare was last chased, and whether the Wrap
 * packet is still with them. No navigator contact and no notes: those are not
 * in `mc_lt_track_list` at all.
 */
function pipelineChipTitle(entry, label) {
  const parts = [`MasterCare Long-Term: ${label}`];
  const waiting = !!entry.wrap_submitted_at && !entry.wrap_approved_at;
  if (waiting) {
    const turnaround = wrapTurnaround({
      wrap_submitted_at: entry.wrap_submitted_at,
      wrap_approved_at: entry.wrap_approved_at,
    });
    parts.push(
      turnaround
        ? `Wrap packet with MasterCare for ${turnaround.days} day${turnaround.days === 1 ? "" : "s"}`
        : "Wrap packet with MasterCare",
    );
  }
  const lastAttempt = formatPacificStamp(entry.last_attempt_at);
  parts.push(lastAttempt ? `Last follow-up ${lastAttempt}` : "No follow-up attempt logged yet");
  return parts.join(" · ");
}

/** Index a `mc_lt_track_list` result by lead id. */
export function indexTrackList(rows) {
  const map = new Map();
  if (!Array.isArray(rows)) return map;
  for (const r of rows) if (r?.lead_id) map.set(r.lead_id, r);
  return map;
}
