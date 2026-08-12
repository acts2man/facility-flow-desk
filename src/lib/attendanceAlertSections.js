// ============================================================================
// attendanceAlertSections.js — WHICH JOB is this alert?
//
// /attendance-alerts was one undifferentiated list ordered by triggered_at
// DESC. That ordering is the whole defect: 11 unavailability notices and 5 real
// coverage emergencies shared one sort key, so a caregiver who did not show up
// this morning ranked below someone giving three weeks' notice for a day off in
// September. Nobody had acknowledged a notice in nine days.
//
// Two jobs, not one:
//
//   URGENT  — a home may be uncovered RIGHT NOW. Someone has to act today.
//   NOTICE  — a caregiver has told us about future dates. Needs a decision,
//             not a scramble.
//
// link_send_failure is URGENT: caregivers are receiving nothing, so they cannot
// submit and their days do not pay. That is a live operational failure, not
// paperwork. ach_enrollment_gap sits BELOW both — payroll hygiene, real but not
// coverage.
//
// An alert_type this module has never seen still renders (SECTION.OTHER). A
// future writer adding a workforce alert_type gets a visible row, never a
// silently dropped one.
//
// This module is pure classification + ordering. It never fetches, never
// writes, and never decides who may SEE a row — that stays in
// attendanceAlertsData.js (attendanceAlertVisible), untouched.
// ============================================================================

export const SECTION = {
  URGENT: "urgent",
  NOTICE: "notice",
  PAYROLL: "payroll",
  OTHER: "other",
};

// Needs coverage now.
export const URGENT_ALERT_TYPES = [
  "no_call_no_show",
  "caregiver_absent",
  "caregiver_late",
  "link_send_failure",
];

// A caregiver told us about future dates.
export const NOTICE_ALERT_TYPES = ["unavailability_notice"];

// Payroll hygiene — below both.
export const PAYROLL_ALERT_TYPES = ["ach_enrollment_gap"];

// The three types that mean A SHIFT IS UNCOVERED and that therefore email the
// Team Leads (see attendanceAlertEmails.js).
//
// DELIBERATELY NARROWER THAN URGENT_ALERT_TYPES. link_send_failure renders in
// the urgent section because it is a live failure someone must act on, but it
// is an LLC-level sending-domain problem — it does not name a caregiver, a
// home, or a shift, so it cannot fill in the "Uncovered: {caregiver} - {home} -
// {date}" subject this email exists to carry. It also already has its own
// notify_roles fan-out. unavailability_notice is absent for the reason this
// whole change exists: emailing on a notice is the exact noise being removed.
export const COVERAGE_EMAIL_TYPES = [
  "no_call_no_show",
  "caregiver_absent",
  "caregiver_late",
];

const URGENT = new Set(URGENT_ALERT_TYPES);
const NOTICE = new Set(NOTICE_ALERT_TYPES);
const PAYROLL = new Set(PAYROLL_ALERT_TYPES);
const COVERAGE_EMAIL = new Set(COVERAGE_EMAIL_TYPES);

/** Which section does this alert belong in? Unknown types → SECTION.OTHER. */
export function sectionOf(alert) {
  const t = alert?.alert_type;
  if (URGENT.has(t)) return SECTION.URGENT;
  if (NOTICE.has(t)) return SECTION.NOTICE;
  if (PAYROLL.has(t)) return SECTION.PAYROLL;
  return SECTION.OTHER;
}

/** Does a NEW alert of this type email the Team Leads? */
export function emailsTeamLeads(alert) {
  return COVERAGE_EMAIL.has(alert?.alert_type);
}

// Newest first — for the urgent section, where "when did this happen" is the
// question. Today's no-show belongs at the top.
function byTriggeredAtDesc(a, b) {
  return String(b?.triggered_at || "").localeCompare(String(a?.triggered_at || ""));
}

/**
 * Notices sort by the notice's START DATE ascending — soonest first. A notice
 * for Aug 14 matters more than one for Sep 21 REGARDLESS of which arrived
 * first, which is precisely what the old triggered_at DESC ordering got
 * backwards.
 *
 * `startsOnById` maps alert.id -> 'yyyy-MM-dd' (see fetchNoticeDetails). A
 * notice whose time_off row could not be read has no start date; it sorts LAST
 * rather than first, so a lookup miss can never fake urgency, and ties break on
 * triggered_at DESC so the order stays stable.
 */
export function sortNotices(alerts, startsOnById = {}) {
  return [...(alerts || [])].sort((a, b) => {
    const sa = startsOnById[a?.id] || null;
    const sb = startsOnById[b?.id] || null;
    if (sa && sb && sa !== sb) return sa < sb ? -1 : 1;
    if (sa && !sb) return -1;
    if (!sa && sb) return 1;
    return byTriggeredAtDesc(a, b);
  });
}

/**
 * Split a visible alert set into the four rendered sections.
 * Urgent / payroll / other are newest-first; notices are sorted by the caller
 * with sortNotices once the start dates are known.
 */
export function splitAlertSections(alerts) {
  const out = { urgent: [], notice: [], payroll: [], other: [] };
  (alerts || []).forEach((a) => { out[sectionOf(a)].push(a); });
  out.urgent.sort(byTriggeredAtDesc);
  out.payroll.sort(byTriggeredAtDesc);
  out.other.sort(byTriggeredAtDesc);
  return out;
}
