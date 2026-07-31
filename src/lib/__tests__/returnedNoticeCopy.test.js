import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The words a caregiver reads when a reviewer sends their document back for a
// correction. They are resolved server-side (off the LLC's doc_noun) so the
// portal page hardcodes no caregiver-facing copy — see the RETURNED-FOR-
// CORRECTION block in supabase/functions/timesheet-portal/index.ts and
// docs/CAREGIVER_LINK_RETURNED_STATE.md.
import { returnedNoticeCopy, docNounOf } from '../../../supabase/functions/_shared/caregiverEmails.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORTAL_SRC = path.resolve(here, '../../../supabase/functions/timesheet-portal/index.ts');

// Every LLC names the document itself; "Timesheet" is the fallback for a blank
// doc_noun and nothing else.
const LLCS = [
  { doc_noun: 'Service Log' },
  { doc_noun: 'Time Log' },
  { doc_noun: 'Work Summary Report' },
];

describe('returnedNoticeCopy — the returned-for-correction notice', () => {
  it("speaks the LLC's own noun in the heading and the submit button", () => {
    for (const sender of LLCS) {
      const c = returnedNoticeCopy(sender);
      expect(c.heading).toContain(sender.doc_noun);
      expect(c.submit_label).toContain(sender.doc_noun);
      expect(c.instruction).toContain(sender.doc_noun);
    }
  });

  it('never emits the word "timesheet" unless the LLC\'s doc_noun is itself Timesheet', () => {
    for (const sender of LLCS) {
      const all = Object.values(returnedNoticeCopy(sender)).join(' ');
      expect(all.toLowerCase()).not.toContain('timesheet');
    }
    // Blank doc_noun is the one case the fallback noun is allowed to surface.
    expect(docNounOf({ doc_noun: null })).toBe('Timesheet');
    expect(returnedNoticeCopy({ doc_noun: null }).heading).toContain('Timesheet');
  });

  it('says "sent back", never "rejected" — this is a correction, not a verdict', () => {
    const all = Object.values(returnedNoticeCopy({ doc_noun: 'Time Log' })).join(' ').toLowerCase();
    expect(all).toContain('sent back');
    expect(all).not.toContain('reject');
    expect(all).not.toContain('denied');
    expect(all).not.toContain('error');
    expect(all).not.toContain('invalid');
  });

  it('attributes the reviewer\'s words to the office and asks for a resubmission', () => {
    const c = returnedNoticeCopy({ doc_noun: 'Service Log' });
    expect(c.note_label.toLowerCase()).toContain('office');
    // The submit button must not reuse the first-time wording.
    expect(c.submit_label.toLowerCase()).toContain('resubmit');
  });

  it('resolves a full notice for a sender row with no doc_noun column at all', () => {
    const c = returnedNoticeCopy({});
    for (const v of Object.values(c)) {
      expect(typeof v).toBe('string');
      expect(v.trim().length).toBeGreaterThan(0);
      expect(v).not.toMatch(/\{|\}/); // never a raw {placeholder}
    }
  });
});

describe('timesheet-portal exposes what the page needs to render the state', () => {
  const src = fs.readFileSync(PORTAL_SRC, 'utf8');

  it('imports the shared notice copy instead of hand-writing it', () => {
    expect(src).toMatch(/returnedNoticeCopy.*from "\.\.\/_shared\/caregiverEmails\.ts"/);
  });

  it('carries doc_noun and returned_notice on the fetch payload', () => {
    expect(src).toMatch(/doc_noun:\s*docNounOf\(sender \?\? \{\}\)/);
    expect(src).toMatch(/returned_notice:\s*prefill \? returnedNoticeCopy\(sender \?\? \{\}\)\s*:\s*null/);
    expect(src).toMatch(/returned_notice:\s*state === "returned" \? returnedNoticeCopy\(sender \?\? \{\}\)\s*:\s*null/);
  });

  it('still treats returned as a signable state (the notice is not a dead end)', () => {
    expect(src).toMatch(/can_sign:\s*state === "open" \|\| state === "returned"/);
  });
});
