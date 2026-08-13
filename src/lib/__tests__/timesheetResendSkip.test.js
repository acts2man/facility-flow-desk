import { describe, it, expect, vi } from 'vitest';

// timesheetLinkSend imports the Supabase client at module load only to invoke the
// dispatcher. The message helpers under test are pure, so stub the client rather
// than stand one up.
vi.mock('@/lib/supabaseClient', () => ({ supabase: { functions: { invoke: vi.fn() } } }));

import { resendSkipMessage, linkSkipMessage } from '@/lib/timesheetLinkSend';

// Every reason the targeted send (supabase/functions/issue-timesheet-links) can
// put in the top-level `reason` of a one-shift response. The office must never
// be shown a bare code, so each one has to come back as a sentence.
const ISSUER_REASONS = [
  'assignment_not_found',
  'no_caregiver_linked',
  'period_closed',
  'no_email',
  'email_bouncing',
  'domain_not_verified',
  'already_submitted',
  'link_ceiling_reached',
  'send_failed',
  'no_sender',
  'not_a_care_home',
  'link_exists',
];

describe('resendSkipMessage — the /timesheets "Resend link" outcome copy', () => {
  it('never leaks a raw reason code for anything the issuer can return', () => {
    ISSUER_REASONS.forEach((reason) => {
      const msg = resendSkipMessage(reason);
      expect(msg, reason).toBeTruthy();
      // A code leaking through means it fell to the parenthesised fallback.
      expect(msg, reason).not.toContain(reason);
      expect(msg, reason).toMatch(/\.$/);
    });
  });

  // The two that decide whether the office can clear the row or stalls on it.
  it('no_email names both ways out: fix the record, or enter the hours', () => {
    const msg = resendSkipMessage('no_email');
    expect(msg).toContain('No email address on file');
    expect(msg).toContain('staff record');
    expect(msg).toMatch(/enter the .+ for them/);
  });

  it('already_submitted points at Reject Again, not at trying again here', () => {
    // The issuer skips a shift whose timecard exists at ANY status, rejected
    // included — so this button can never help a rejected caregiver, and saying
    // "not sent" alone is what cost hours during the Jul 25 - Aug 7 close.
    const msg = resendSkipMessage('already_submitted');
    expect(msg).toContain('rejected timecard');
    expect(msg).toContain('Reject Again');
    expect(msg).toContain('Timecard Approval');
  });

  it('uses the LLC doc noun, so a 1099 contractor is never called a timesheet', () => {
    expect(resendSkipMessage('no_email', 'Activity Log')).toContain('enter the activity log for them');
    // Blank / missing doc_noun falls back to Timesheet, same rule as docNounOf().
    expect(resendSkipMessage('no_email', '   ')).toContain('enter the timesheet for them');
  });

  it('defers every other reason to the shared vocabulary — one set of words', () => {
    ISSUER_REASONS
      .filter((r) => r !== 'no_email' && r !== 'already_submitted')
      .forEach((r) => {
        expect(resendSkipMessage(r, 'Time Log'), r).toBe(linkSkipMessage(r, 'Time Log'));
      });
  });
});

describe('linkSkipMessage — codes that used to fall through as raw text', () => {
  it('explains a suppressed address and points at the fix that clears the flag', () => {
    const msg = linkSkipMessage('email_bouncing');
    expect(msg).not.toContain('email_bouncing');
    expect(msg).toContain('staff record');
  });

  it('explains the per-user send ceiling', () => {
    const msg = linkSkipMessage('link_ceiling_reached');
    expect(msg).not.toContain('link_ceiling_reached');
    expect(msg).toMatch(/try again/i);
  });
});
