// Canned rejection reasons for the timecard reject dialog.
//
// WHY THIS EXISTS — rejection notes used to be pure free text and go straight to
// the caregiver. Real notes logged by a team lead in one week:
//   "Hi Manoa, please can you Follow the time break on your Timesheet Please"
//   "please if you add the breaks down on you timesheets"
//   "Hi Kara can you redo and follow the clock out time thank you"
// Four of six used the word "timesheet". Caregivers are 1099 contractors and
// that word must never reach them — every LLC names the document itself via
// `llc_sender.doc_noun` ("Time Log", "Contractor Activity", …). Typed text
// cannot be corrected by code after the fact; the table has had to be swept by
// hand. A picklist fixes the wording at the source.
//
// This module is PURE — no Supabase client, no React — so the wording, the
// personalisation and the banned-word guard are all unit-testable on their own.
//
// The picklist is a STARTING POINT, never a replacement: the filled text lands
// in the (always required, always editable) comment box and the reviewer sends
// whatever they end up with.

// Fallback document noun, used ONLY when the LLC's doc_noun is null/blank —
// never an empty string. Mirrors docNounOf() in lib/timecardReject.js and
// docNounOf() in supabase/functions/_shared/caregiverEmails.ts.
export const DEFAULT_DOC_NOUN = 'Timesheet';

// The word that must never reach a 1099 contractor — unless it is genuinely
// that LLC's own doc_noun (one inactive LLC still uses "Timesheet").
const BANNED_WORD_RE = /timesheets?/gi;

/** The LLC's caregiver-facing document noun, or the shared default when unset. */
export function docNounOrDefault(docNoun) {
  const noun = typeof docNoun === 'string' ? docNoun.trim() : '';
  return noun || DEFAULT_DOC_NOUN;
}

/**
 * The caregiver's first name for a greeting. Falls back to "there" so a blank
 * name still yields a readable "Hi there," rather than "Hi ,".
 * Shared with lib/timecardReject.js so the email greeting and the canned
 * reason greeting can never drift apart.
 */
export function firstNameOf(fullName) {
  const n = String(fullName || '').trim();
  return n ? n.split(/\s+/)[0] : 'there';
}

// The catalogue. `id` values are STABLE — they are what gets recorded so the
// common rejection causes can be counted later, so renaming one would break the
// history. Labels are what the reviewer picks from; templates are what lands in
// the comment box, phrased warmly and plainly because they are read by a
// caregiver, often on a phone at 7am.
//
// `{first}` -> caregiver's first name, `{doc_noun}` -> that LLC's document noun.
export const OTHER_REASON_ID = 'other';

export const REJECT_REASONS = [
  {
    id: 'break_times_mismatch',
    label: "Break times don't match what was scheduled",
    template:
      "Hi {first}, your break times don't match the breaks you were scheduled for. " +
      'Please open your {doc_noun}, enter the breaks you actually took, and send it back.',
  },
  {
    id: 'breaks_missing',
    label: 'Breaks are missing',
    template:
      'Hi {first}, your {doc_noun} is missing some break times. ' +
      'Please add all three breaks and send it back.',
  },
  {
    id: 'break_times_wrong',
    label: 'Break times look wrong',
    template:
      "Hi {first}, one of the break times on your {doc_noun} doesn't look right. " +
      'Please check them and send it back.',
  },
  {
    id: 'clock_in_out_check',
    label: 'Clock in or clock out needs checking',
    template:
      "Hi {first}, the start or end time on your {doc_noun} doesn't match your shift. " +
      'Please check it and send it back.',
  },
  {
    id: 'hours_mismatch',
    label: "Hours don't match the shift",
    template:
      "Hi {first}, the hours on your {doc_noun} don't match the shift you were scheduled for. " +
      'Please check and send it back.',
  },
  {
    id: 'sleep_disclosure',
    label: 'Sleep disclosure needed',
    template:
      'Hi {first}, you reported less than five hours of uninterrupted sleep. ' +
      'Please add the reason on your {doc_noun} and send it back.',
  },
  {
    // Deliberately last, and deliberately template-less: picking "Other" clears
    // the box for free text rather than seeding it.
    id: OTHER_REASON_ID,
    label: 'Other — write my own',
    template: null,
  },
];

/** Look up one catalogue entry by id. Returns null for an unknown id. */
export function findReason(id) {
  if (!id) return null;
  return REJECT_REASONS.find((r) => r.id === id) || null;
}

/**
 * Fill one canned reason for a specific caregiver at a specific LLC.
 *
 * @param id                 catalogue id (OTHER_REASON_ID / unknown -> '')
 * @param opts.caregiverName the caregiver's full name (first name is used)
 * @param opts.docNoun       that LLC's llc_sender.doc_noun
 * @returns the personalised comment text, or '' when there is nothing to seed.
 */
export function fillReasonText(id, { caregiverName, docNoun } = {}) {
  const reason = findReason(id);
  if (!reason?.template) return '';
  return reason.template
    .replace(/\{first\}/g, firstNameOf(caregiverName))
    .replace(/\{doc_noun\}/g, docNounOrDefault(docNoun));
}

/**
 * True when the comment says "timesheet" (or "timesheets") and that is NOT this
 * LLC's own document noun — i.e. the word is about to reach a 1099 contractor
 * who should never see it.
 *
 * This is a WARNING condition, never a blocker: a reviewer may have a reason.
 */
export function hasBannedWord(text, docNoun) {
  const noun = docNounOrDefault(docNoun);
  if (noun.trim().toLowerCase() === 'timesheet') return false; // it IS their word
  BANNED_WORD_RE.lastIndex = 0; // /g regex — reset before every test
  return BANNED_WORD_RE.test(String(text || ''));
}

/**
 * The one-tap fix: swap every "timesheet"/"timesheets" for this LLC's own
 * document noun. The noun is inserted verbatim (title case) because that is how
 * every caregiver-facing template already renders it mid-sentence — "your Time
 * Log", not "your time log". A plural ("timesheets") becomes the singular noun,
 * which may need a light touch-up; the box stays editable for exactly that.
 */
export function swapBannedWord(text, docNoun) {
  const noun = docNounOrDefault(docNoun);
  return String(text || '').replace(BANNED_WORD_RE, noun);
}

/** The inline warning copy shown when hasBannedWord() is true. */
export function bannedWordWarning(docNoun) {
  return `This home calls it a ${docNounOrDefault(docNoun)}. Caregivers are 1099 contractors — please avoid "timesheet".`;
}
