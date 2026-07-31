// Canned rejection reasons — wording, personalisation, and the banned-word guard.
//
// These are the rules that keep the word "timesheet" away from 1099
// contractors, so they are tested against the REAL doc_nouns in use
// ("Contractor Activity" at Vita Bella, "Time Log" at Sacramento Senior Living,
// "Work Summary Report" at Golden Heritage).

import { describe, it, expect } from 'vitest';
import {
  REJECT_REASONS, OTHER_REASON_ID, DEFAULT_DOC_NOUN,
  findReason, fillReasonText, docNounOrDefault, firstNameOf,
  hasBannedWord, swapBannedWord, bannedWordWarning,
} from '@/lib/timecardRejectReasons';

describe('the catalogue', () => {
  it('has stable, unique ids and ends with the free-text "Other" choice', () => {
    const ids = REJECT_REASONS.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      'break_times_mismatch',
      'breaks_missing',
      'break_times_wrong',
      'clock_in_out_check',
      'hours_mismatch',
      'sleep_disclosure',
      OTHER_REASON_ID,
    ]);
    expect(REJECT_REASONS.at(-1).template).toBeNull();
  });

  it('never hard-codes the banned word in a label or template', () => {
    REJECT_REASONS.forEach((r) => {
      expect(r.label).not.toMatch(/timesheet/i);
      expect(r.template || '').not.toMatch(/timesheet/i);
    });
  });

  it('every seeding template personalises BOTH the name and the doc noun', () => {
    REJECT_REASONS.filter((r) => r.template).forEach((r) => {
      expect(r.template).toContain('{first}');
      expect(r.template).toContain('{doc_noun}');
    });
  });
});

describe('fillReasonText', () => {
  it('fills a Vita Bella card with "Contractor Activity"', () => {
    const text = fillReasonText('breaks_missing', {
      caregiverName: 'Manoa Tuilagi',
      docNoun: 'Contractor Activity',
    });
    expect(text).toBe(
      'Hi Manoa, your Contractor Activity is missing some break times. ' +
        'Please add all three breaks and send it back.',
    );
  });

  it('fills the SAME reason at Sacramento Senior Living with "Time Log"', () => {
    const text = fillReasonText('breaks_missing', {
      caregiverName: 'Kara Nguyen',
      docNoun: 'Time Log',
    });
    expect(text).toBe(
      'Hi Kara, your Time Log is missing some break times. ' +
        'Please add all three breaks and send it back.',
    );
  });

  it('substitutes the doc noun in every reason, at a third LLC', () => {
    REJECT_REASONS.filter((r) => r.template).forEach((r) => {
      const text = fillReasonText(r.id, {
        caregiverName: 'Dee Johnson',
        docNoun: 'Work Summary Report',
      });
      expect(text).toContain('Work Summary Report');
      expect(text.startsWith('Hi Dee,')).toBe(true);
      expect(text).not.toMatch(/\{first\}|\{doc_noun\}/);
    });
  });

  it('returns an empty box for "Other" and for an unknown id', () => {
    const opts = { caregiverName: 'Kara Nguyen', docNoun: 'Time Log' };
    expect(fillReasonText(OTHER_REASON_ID, opts)).toBe('');
    expect(fillReasonText('not_a_reason', opts)).toBe('');
    expect(fillReasonText(null, opts)).toBe('');
  });

  it('falls back to "Timesheet" only when the LLC has no doc_noun', () => {
    expect(fillReasonText('breaks_missing', { caregiverName: 'Kara', docNoun: '  ' }))
      .toContain(`your ${DEFAULT_DOC_NOUN} is missing`);
  });

  it('greets a blank name as "there" rather than "Hi ,"', () => {
    expect(fillReasonText('breaks_missing', { caregiverName: '', docNoun: 'Time Log' }))
      .toContain('Hi there,');
  });
});

describe('helpers', () => {
  it('firstNameOf takes the first token, or "there"', () => {
    expect(firstNameOf('Manoa Tuilagi')).toBe('Manoa');
    expect(firstNameOf('  Kara   Nguyen ')).toBe('Kara');
    expect(firstNameOf('')).toBe('there');
    expect(firstNameOf(null)).toBe('there');
  });

  it('docNounOrDefault trims and falls back', () => {
    expect(docNounOrDefault('  Time Log ')).toBe('Time Log');
    expect(docNounOrDefault('')).toBe(DEFAULT_DOC_NOUN);
    expect(docNounOrDefault(null)).toBe(DEFAULT_DOC_NOUN);
  });

  it('findReason resolves known ids only', () => {
    expect(findReason('hours_mismatch')?.id).toBe('hours_mismatch');
    expect(findReason('nope')).toBeNull();
    expect(findReason(null)).toBeNull();
  });
});

describe('the banned-word guard', () => {
  it('fires on the real notes that motivated this change', () => {
    const noun = 'Time Log';
    expect(hasBannedWord('Hi Manoa, please can you Follow the time break on your Timesheet Please', noun)).toBe(true);
    expect(hasBannedWord('please if you add the breaks down on you timesheets', noun)).toBe(true);
  });

  it('is case-insensitive and catches the plural', () => {
    expect(hasBannedWord('TIMESHEET', 'Time Log')).toBe(true);
    expect(hasBannedWord('timesheets', 'Time Log')).toBe(true);
    expect(hasBannedWord('TimeSheet', 'Time Log')).toBe(true);
  });

  it('does NOT fire when the LLC genuinely calls it a Timesheet', () => {
    expect(hasBannedWord('please fix your timesheet', 'Timesheet')).toBe(false);
    expect(hasBannedWord('please fix your timesheet', ' timesheet ')).toBe(false);
  });

  it('stays quiet when the LLC has no doc_noun at all — the default IS "Timesheet"', () => {
    // A blank doc_noun means the caregiver-facing word is already "Timesheet",
    // so there is nothing to warn about.
    expect(hasBannedWord('please fix your timesheet', '')).toBe(false);
  });

  it('does not fire on clean text', () => {
    expect(hasBannedWord('Hi Kara, please check your Time Log.', 'Time Log')).toBe(false);
    expect(hasBannedWord('', 'Time Log')).toBe(false);
  });

  it('is not sticky across calls (the /g regex is reset each time)', () => {
    const noun = 'Time Log';
    for (let i = 0; i < 5; i += 1) {
      expect(hasBannedWord('your timesheet needs fixing', noun)).toBe(true);
    }
  });
});

describe('the one-tap fix', () => {
  it('swaps every occurrence for this LLC’s own noun', () => {
    expect(swapBannedWord('Your Timesheet is wrong; fix the timesheet today.', 'Contractor Activity'))
      .toBe('Your Contractor Activity is wrong; fix the Contractor Activity today.');
  });

  it('produces the right noun per LLC', () => {
    const note = 'please redo your timesheet';
    expect(swapBannedWord(note, 'Time Log')).toBe('please redo your Time Log');
    expect(swapBannedWord(note, 'Contractor Activity')).toBe('please redo your Contractor Activity');
    expect(swapBannedWord(note, 'Work Summary Report')).toBe('please redo your Work Summary Report');
  });

  it('clears the warning it was offered for', () => {
    const noun = 'Contractor Activity';
    const before = 'please if you add the breaks down on you timesheets';
    expect(hasBannedWord(before, noun)).toBe(true);
    const after = swapBannedWord(before, noun);
    expect(hasBannedWord(after, noun)).toBe(false);
    expect(after).toBe('please if you add the breaks down on you Contractor Activity');
  });

  it('leaves clean text untouched', () => {
    const clean = 'Hi Kara, please check your Time Log.';
    expect(swapBannedWord(clean, 'Time Log')).toBe(clean);
  });

  it('names the LLC’s noun in the warning copy', () => {
    expect(bannedWordWarning('Contractor Activity')).toBe(
      'This home calls it a Contractor Activity. Caregivers are 1099 contractors — please avoid "timesheet".',
    );
    expect(bannedWordWarning('')).toContain(DEFAULT_DOC_NOUN);
  });
});
