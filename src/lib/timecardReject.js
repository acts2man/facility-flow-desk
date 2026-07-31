// Timecard reject flow — orchestrates a single reviewer rejection.
//
// One user action (reject with a comment) fans out to THREE effects:
//   1. Write the rejection onto the timecard (status='rejected' + reviewer-side
//      rejection_note / rejected_by / rejected_at). This is DISTINCT from
//      timecard.dispute_note, which is the caregiver's side — never reused here.
//   2. Email the caregiver at staff.contact_email through the shared
//      `crm-send-messages` edge function (invoked as
//      base44.functions.invoke('crmSendMessage', …)). We add no new edge
//      function and no sandbox bypass — sandbox redirect applies for free.
//      The FROM identity is the timecard's OWN LLC (Facility → llc_id →
//      llc_sender), never the parent company: the twelve LLCs are presented to
//      1099 contractors as unrelated employers, and every other caregiver email
//      already sends as that LLC. See senderIdentityFor() below.
//   3. Create a follow-up `task` assigned to the rejecting reviewer, due
//      tomorrow, linked back to the timecard.
//
// The email carries a BUTTON to the caregiver's own timesheet
// ({llc_sender.portal_base_url}/t/{token}). Without it the email tells a
// caregiver to resubmit and gives them no way to do it — see
// resolveCorrectionLink() for how the token is chosen or re-issued.
//
// HARD RULE — ~34 active staff have no contact_email. A missing address must
// NEVER fail the rejection: we still write the rejection and still create the
// task; we simply skip the email and flag the task title "(NO EMAIL)". The same
// applies to the link: if none can be produced the email goes out WITHOUT a
// button and the task is flagged "(NO LINK)", rather than failing. The email
// send itself is best-effort — a Resend hiccup is swallowed, never blocking the
// rejection or the task.

import { base44 } from '@/api/base44Client';
import { fmtDate, addDaysISO } from '@/lib/timesheetsData';
import { todayLA } from '@/lib/dateLA';
import { resolveLlcSenderIdentity } from '@/lib/llcSenders';
import { issueCorrectionLink } from '@/lib/timesheetLinkSend';
import { firstNameOf, findReason, OTHER_REASON_ID } from '@/lib/timecardRejectReasons';

// LAST-RESORT sender, used ONLY when the timecard's LLC cannot be resolved to a
// usable llc_sender identity (no facility, no llc_id, no sender row, or a
// placeholder/pending sending domain). The twelve LLCs are presented to
// contractors as unrelated employers, so this parent-company identity leaking
// into a caregiver's inbox is a defect — it is a fallback that keeps the
// rejection from failing, never the normal path, and every use is logged.
const FALLBACK_FROM_EMAIL = 'support@sacseniorcarecrm.com';
const FALLBACK_FROM_NAME = 'Sacramento Senior Care';
const FALLBACK_REPLY_TO = 'support@inbox.sacseniorcarecrm.com';

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
// Attribute-safe escape for the href — esc() alone leaves a double quote intact,
// which would break out of the attribute.
function escAttr(s) {
  return esc(s).replace(/"/g, '&quot;');
}
function linesToHtml(lines) {
  return lines.map((l) => `<p>${esc(l).replace(/\n/g, '<br/>')}</p>`).join('\n');
}

// The "open my <doc>" button. Deliberately mirrors the conventions of the
// caregiver link/receipt emails (supabase/functions/_shared/caregiverEmails.ts):
// table-based, inline styles only, no external CSS or web fonts, a padded block
// anchor that stays a comfortable tap target at 360px. It cannot IMPORT that
// renderer — that module is Deno-side and this runs in the browser bundle — so
// it takes the same brand_* fields off the LLC's sender row to stay visually of
// a piece with the emails the caregiver already gets from that home.
function buttonHtml(url, label, sender) {
  const bg = sender?.brand_button || '#1F6F5C';
  const font = sender?.brand_font || 'Georgia, serif';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0"><tr><td>
<a href="${escAttr(url)}" style="display:block;text-align:center;background:${escAttr(bg)};color:#ffffff;text-decoration:none;padding:16px 20px;border-radius:10px;font-weight:700;font-size:16px;font-family:${escAttr(font)}">${esc(label)}</a>
</td></tr></table>`;
}
// firstNameOf lives in lib/timecardRejectReasons.js so the greeting in this
// email and the greeting a canned reason seeds into the comment box are
// produced by ONE function and can never drift apart.

// Hidden per-timecard thread, idempotent on external_thread_key. Exists ONLY so
// crm-send-messages logs the send to communication_message (it only logs when a
// thread_id is supplied). inbox_type='timecard' is a non-inbox value no
// personal/team/internal inbox query matches, so it never surfaces in the CRM
// inbox. Best-effort: a failure here just means the email sends unlogged.
async function getOrCreateTimecardThread(tc, subject) {
  const external_thread_key = `timecard_reject_${tc.id}`;
  try {
    const existing = await base44.entities.CommunicationThread.filter({ external_thread_key });
    if (Array.isArray(existing) && existing.length > 0) return existing[0];
  } catch (e) {
    console.warn('[timecardReject] thread lookup failed', e);
  }
  return base44.entities.CommunicationThread.create({
    external_thread_key,
    inbox_type: 'timecard', // non-inbox type → invisible in every inbox query
    source_channel: 'system',
    subject,
    status: 'open',
    last_message_at: new Date().toISOString(),
  });
}

// Resolve the llc_sender row that owns this timecard's facility
// (Facility → llc_id → llc_sender). ONE lookup chain serves both the
// caregiver-facing document noun AND the sending identity — they must come from
// the same LLC or the email says one company and comes from another.
// Returns the sender row, or null when any hop is missing.
async function resolveLlcSender(row, tc) {
  const facilityId = tc?.facility_id || row?.facilityId || null;
  if (!facilityId) return null;
  try {
    const facs = await base44.entities.Facility.filter({ id: facilityId });
    const llcId = (Array.isArray(facs) ? facs[0] : null)?.llc_id;
    if (!llcId) return null;
    const senders = await base44.entities.LlcSender.filter({ llc_id: llcId });
    return (Array.isArray(senders) ? senders[0] : null) || null;
  } catch (e) {
    console.warn('[timecardReject] llc_sender lookup failed', e);
    return null;
  }
}

// The LLC's caregiver-facing document noun. Caregivers are 1099 contractors, so
// the word "timesheet" must never reach them; every LLC names the document
// itself ("Time Log", "Work Summary Report", …). Falls back to "Timesheet" ONLY
// when doc_noun is null/blank — never an empty string — mirroring the shared
// caregiverEmails renderer's rule.
function docNounOf(sender) {
  const noun = typeof sender?.doc_noun === 'string' ? sender.doc_noun.trim() : '';
  return noun || 'Timesheet';
}

// The caregiver-visible sending identity: the LLC's OWN from-address, display
// name and reply-to — the same identity every other caregiver email uses.
// resolveLlcSenderIdentity (src/lib/llcSenders.js) is the shared gate: it
// rejects blank fields AND placeholder "…@PENDING.com" domains, which are seeded
// before an LLC's sending domain is verified and would hard-bounce. The
// send-timesheet-reminders edge function applies the same is_active /
// domain_verified discipline before sending as an LLC.
//
// The display name is the LLC's display_name ALONE — the doc_noun is NOT
// appended, so this email matches the link and receipt emails the caregiver
// already gets from that LLC.
function senderIdentityFor(sender, tc) {
  const identity = resolveLlcSenderIdentity(sender);
  if (identity.ready && sender?.is_active !== false) {
    return { fromEmail: identity.fromEmail, fromName: identity.fromName, replyTo: identity.replyTo, llcResolved: true };
  }
  console.warn(
    `[timecardReject] no usable LLC sender for timecard ${tc?.id || '(unknown)'} ` +
      `(${identity.reason || 'llc_sender is inactive'}); falling back to the shared ${FALLBACK_FROM_EMAIL} identity.`,
  );
  return { fromEmail: FALLBACK_FROM_EMAIL, fromName: FALLBACK_FROM_NAME, replyTo: FALLBACK_REPLY_TO, llcResolved: false };
}

// Resolve the caregiver's email. Prefers the value already on the screen row
// (loadPeriod carries caregiverEmail); falls back to a staff lookup only if the
// row didn't carry it. Returns a trimmed non-empty string, or null.
async function resolveCaregiverEmail(row, staffId) {
  const fromRow = typeof row?.caregiverEmail === 'string' ? row.caregiverEmail.trim() : '';
  if (fromRow) return fromRow;
  if (row && 'caregiverEmail' in row) return null; // row explicitly says no email
  if (!staffId) return null;
  try {
    const rows = await base44.entities.Staff.filter({ id: staffId });
    const s = Array.isArray(rows) ? rows[0] : null;
    const e = (s?.contact_email || '').trim();
    return e || null;
  } catch (e) {
    console.warn('[timecardReject] staff email lookup failed', e);
    return null;
  }
}

// How long a link stays valid after the shift ends. This is NOT enforced here —
// public.enforce_timesheet_link_grace() (BEFORE INSERT on timesheet_link) is the
// authority and unconditionally sets valid_until = shift_end + 24h, discarding
// whatever the inserter asks for. The constant is mirrored here (as it already
// is in issue-timesheet-links) only to PREDICT whether issuing a replacement
// would produce a live link, so we don't mint a duplicate row that is born just
// as expired as the one we already have.
const GRACE_MS = 24 * 60 * 60 * 1000;

// A link the portal will actually open for a rejected timecard.
//
// Ladder (see the PR for why the middle rung is conditional):
//   • a live, unexpired, non-revoked link            → reuse that token
//   • no link at all, or every link is revoked       → issue a fresh one
//   • links exist but all expired                    → issue a fresh one ONLY if
//     a fresh one would actually be live (shift ended < 24h ago). For an older
//     shift the grace trigger would stamp the replacement with the SAME past
//     valid_until, so re-issuing buys nothing and just adds a row — reuse the
//     newest non-revoked token instead.
//
// Reused-but-expired tokens still work: the portal's "returned" state is the one
// state link expiry does not gate (see the timesheet-portal state machine).
// Revoked tokens do NOT work there, which is why they always force a re-issue.
//
// Never throws. A rejection must never fail because a link could not be built.
async function resolveCorrectionLink({ tc, row, sender }) {
  const assignmentId = tc?.schedule_assignment_id || row?.assignmentId || null;
  const base = String(sender?.portal_base_url || '').trim().replace(/\/+$/, '');
  if (!assignmentId) {
    console.warn(`[timecardReject] timecard ${tc?.id} has no schedule_assignment_id; sending without a link`);
    return null;
  }
  if (!base) {
    console.warn(`[timecardReject] LLC ${sender?.llc_id || '(unresolved)'} has no portal_base_url; sending without a link`);
    return null;
  }

  const urlFor = (token) => `${base}/t/${token}`;
  const now = Date.now();
  let links = [];
  try {
    const rows = await base44.entities.TimesheetLink.filter(
      { schedule_assignment_id: assignmentId }, '-valid_until', 50,
    );
    links = (Array.isArray(rows) ? rows : [])
      // A token belongs to ONE caregiver — never hand over another's link.
      .filter((l) => l && l.token && (!tc?.staff_id || l.staff_id === tc.staff_id))
      .sort((a, b) => new Date(b.valid_until || 0) - new Date(a.valid_until || 0));
  } catch (e) {
    console.warn('[timecardReject] timesheet_link lookup failed', e);
  }

  const usable = links.filter((l) => l.status !== 'revoked' && l.status !== 'expired');
  const live = usable.filter((l) => l.valid_until && new Date(l.valid_until).getTime() > now);
  if (live.length) {
    return { url: urlFor(live[0].token), token: live[0].token, validUntil: live[0].valid_until, live: true, reissued: false };
  }

  let shiftEndMs = null;
  try {
    const sas = await base44.entities.ScheduleAssignment.filter({ id: assignmentId });
    const end = (Array.isArray(sas) ? sas[0] : null)?.shift_end;
    if (end) shiftEndMs = new Date(end).getTime();
  } catch (e) {
    console.warn('[timecardReject] schedule_assignment lookup failed', e);
  }
  const freshWouldBeLive = shiftEndMs != null && shiftEndMs + GRACE_MS > now;

  if (!usable.length || freshWouldBeLive) {
    const issued = await issueCorrectionLink(assignmentId);
    if (issued?.token) {
      const validUntil = issued.valid_until || null;
      return {
        url: issued.url || urlFor(issued.token),
        token: issued.token,
        validUntil,
        live: !!validUntil && new Date(validUntil).getTime() > now,
        reissued: true,
      };
    }
    console.warn(`[timecardReject] could not issue a replacement link for shift ${assignmentId}`);
  }

  if (usable.length) {
    return { url: urlFor(usable[0].token), token: usable[0].token, validUntil: usable[0].valid_until, live: false, reissued: false };
  }
  return null;
}

/**
 * Reject one timecard with a required reviewer comment.
 *
 * @param opts.tc       the timecard row (id, staff_id, facility_id, work_date)
 * @param opts.row      the screen row (caregiverName, caregiverEmail, homeName,
 *                      workDate, facilityId) — optional but preferred
 * @param opts.comment  the reviewer's rejection comment (REQUIRED, non-empty)
 * @param opts.reasonCode  which canned reason seeded the comment, if any — a
 *                      REJECT_REASONS id (lib/timecardRejectReasons.js), or
 *                      null for free text. See the persistence note below.
 * @param opts.user     the rejecting user (user.id = user_profile.id)
 * @returns {Promise<{emailed: boolean, taskId: string|null, linked: boolean,
 *                    linkUrl: string|null, reasonCode: string|null}>}
 */
export async function rejectTimecard({ tc, row, comment, reasonCode, user }) {
  const note = String(comment || '').trim();
  if (!note) throw new Error('A rejection comment is required.');
  if (!tc?.id) throw new Error('Missing timecard to reject.');

  // Normalise the canned-reason id against the catalogue so a stale or hand-made
  // value can never be recorded as if it were a real reason.
  //
  // NOT YET PERSISTED — there is no column that fits. `timecard.rejection_note`
  // is the caregiver-facing text (emailed verbatim, so a code cannot be smuggled
  // into it); `timecard.notes` / `dispute_note` / `caregiver_note` are all other
  // people's fields; and `task.task_type` belongs to the compliance-task
  // vocabulary, not this one. A one-column additive migration is proposed with
  // this change (see the PR):
  //     alter table public.timecard
  //       add column if not exists reject_reason_code text;
  // Once that column exists, adding `reject_reason_code: normalisedReason` to
  // the update payload below is the whole change, and counting the common causes
  // becomes `select reject_reason_code, count(*) … group by 1`.
  //
  // "Other" is the free-text choice, so it records as no canned reason at all.
  const matched = findReason(reasonCode);
  const normalisedReason = matched && matched.id !== OTHER_REASON_ID ? matched.id : null;

  const nowIso = new Date().toISOString();

  // 1. Write the rejection onto the timecard (reviewer-side fields only).
  await base44.entities.Timecard.update(tc.id, {
    status: 'rejected',
    rejection_note: note,
    rejected_by: user?.id || null,
    rejected_at: nowIso,
  });

  const staffName = row?.caregiverName || 'Caregiver';
  const homeName = row?.homeName || 'the home';
  const workDateLabel = fmtDate(row?.workDate || tc.work_date);
  const llcSender = await resolveLlcSender(row, tc);
  const docNoun = docNounOf(llcSender);
  const { fromEmail, fromName, replyTo } = senderIdentityFor(llcSender, tc);
  const caregiverEmail = await resolveCaregiverEmail(row, tc.staff_id);
  const emailed = !!caregiverEmail;

  // 2. The link the caregiver needs to act on the email. Resolved BEFORE the
  //    send (and regardless of whether we have an address) so the follow-up task
  //    can carry it even when the caregiver can't be emailed.
  const link = await resolveCorrectionLink({ tc, row, sender: llcSender });

  // 3. Email the caregiver — only when we have an address. Best-effort: never
  //    let an email problem surface to (or undo) the rejection.
  if (emailed) {
    try {
      const subject = `${docNoun} returned — ${workDateLabel}`;
      const lines = [
        `Hi ${firstNameOf(staffName)},`,
        `Your ${docNoun} for ${workDateLabel} at ${homeName} was returned by the office and needs a correction.`,
        `Reviewer's comment:`,
        note,
        link
          ? `Please correct your ${workDateLabel} ${docNoun} and resubmit it using the button below.`
          // No link to give: never tell them to "resubmit it" with no way to.
          : `Please reply to this email and we'll send you a new link to correct and resubmit your ${docNoun}.`,
      ];
      // The button is the whole point of this email — a bare URL in a sentence
      // is not a call to action on a phone. The plain-text part still carries
      // the raw URL for clients that strip HTML.
      const bodyHtml = link
        ? linesToHtml(lines) + buttonHtml(link.url, `Open my ${docNoun}`, llcSender)
        : linesToHtml(lines);
      const text = link ? [...lines, link.url].join('\n\n') : lines.join('\n\n');
      let threadId = null;
      try {
        const thread = await getOrCreateTimecardThread(tc, subject);
        threadId = thread?.id || null;
      } catch (e) {
        console.warn('[timecardReject] thread getOrCreate failed; sending unlogged', e);
      }
      await base44.functions.invoke('crmSendMessage', {
        type: 'email',
        to_email: caregiverEmail,
        from_email: fromEmail,
        from_display_name: fromName,
        reply_to_email: replyTo,
        thread_id: threadId || undefined,
        conversation_id: threadId || undefined,
        subject,
        text,
        body_html: bodyHtml,
      });
    } catch (e) {
      console.warn('[timecardReject] caregiver email failed (non-blocking)', e);
    }
  }

  // 4. Follow-up task for the rejecting reviewer (assigned_to = assigned_by).
  //    Created whether or not the caregiver was emailed or a link was produced;
  //    the title flags BOTH gaps so the reviewer knows exactly what is missing —
  //    a caregiver who got neither an address nor a link cannot act at all.
  const flags = [];
  if (!emailed) flags.push('NO EMAIL');
  if (!link) flags.push('NO LINK');
  const flag = flags.length ? ` (${flags.join(', ')})` : '';
  const title = `Follow up${flag}: revised ${docNoun} — ${staffName} ${workDateLabel}`;
  const acceptance = [
    emailed
      ? `${staffName} was emailed to correct and resubmit their ${workDateLabel} ${docNoun}.`
      : `No email on file for ${staffName} — contact them directly about the returned ${workDateLabel} ${docNoun}.`,
    // The link goes in the task too, so whoever chases this can send it straight
    // from here instead of hunting for the caregiver's original email.
    link
      ? `Their ${docNoun} link: ${link.url}`
      : `No link could be produced for this shift — the caregiver has no way to resubmit until one is issued.`,
    `Confirm the corrected timecard is resubmitted, then re-review it.`,
  ].join('\n\n');

  let task = null;
  try {
    task = await base44.entities.Task.create({
      title,
      description: note,
      acceptance_criteria: acceptance,
      assigned_to: user?.id || null,
      assigned_by: user?.id || null,
      priority: 'normal',
      source: 'timecard_reject',
      status: 'pending',
      due_date: addDaysISO(todayLA(), 1),
      facility_id: tc.facility_id || row?.facilityId || null,
      timecard_id: tc.id,
    });
  } catch (e) {
    // The timecard is already rejected (and the caregiver possibly emailed) — be
    // honest that the follow-up task did not get created rather than silently
    // swallowing it.
    console.error('[timecardReject] follow-up task create failed', e);
    throw new Error(
      `Timecard was rejected${emailed ? ' and the caregiver was emailed' : ''}, but creating the follow-up task failed: ${e?.message || e}`,
    );
  }

  // `linked` and `reasonCode` are both additive — existing callers read only
  // `emailed` and `taskId`.
  return {
    emailed,
    taskId: task?.id || null,
    linked: !!link,
    linkUrl: link?.url || null,
    reasonCode: normalisedReason,
  };
}
