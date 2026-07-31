import { describe, it, expect, vi } from 'vitest';

// These helpers are pure, but the module imports the Supabase-backed client at
// load time, so stub it out (mirrors timesheetAttention.test.js).
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import { noteFlags, certificationPoints, CERTIFICATION_TEXT } from '@/lib/timesheetsData';

describe('noteFlags — FIX 4 note vs compliance classification', () => {
  it('no note fields → nothing flagged', () => {
    expect(noteFlags({})).toEqual({ hasNote: false, hasSleep: false, hasFlag: false });
  });

  it('a caregiver_note is a comment note', () => {
    const f = noteFlags({ caregiver_note: 'ran 10 min late' });
    expect(f.hasNote).toBe(true);
    expect(f.hasSleep).toBe(false);
    expect(f.hasFlag).toBe(true);
  });

  it('a dispute_note is a comment note', () => {
    expect(noteFlags({ dispute_note: 'hours are wrong' }).hasNote).toBe(true);
  });

  it('a self_report_reason is a comment note', () => {
    expect(noteFlags({ self_report_reason: 'car trouble' }).hasNote).toBe(true);
  });

  it('a sleep_disclosure_reason is a COMPLIANCE item, NOT a comment note', () => {
    const f = noteFlags({ sleep_disclosure_reason: 'resident needed care all night' });
    expect(f.hasSleep).toBe(true);
    expect(f.hasNote).toBe(false); // distinct badge, never lumped with comments
    expect(f.hasFlag).toBe(true);  // still floats the card to the top
  });

  it('null/undefined timecard is safe', () => {
    expect(noteFlags(null)).toEqual({ hasNote: false, hasSleep: false, hasFlag: false });
  });
});

describe('certificationPoints — FIX 2 full certification text', () => {
  it('returns the full attestation for the known version', () => {
    const pts = certificationPoints('2026-07-22');
    expect(pts).toEqual(CERTIFICATION_TEXT['2026-07-22']);
    expect(pts.length).toBe(6);
    expect(pts[0]).toMatch(/personally worked at the facility/i);
  });

  // An unmirrored version must NEVER borrow another version's text — the drawer
  // shows an explicit "unavailable" notice instead. certificationPoints signals
  // that by returning null (never a different version's array).
  it('returns null for an unrecognised version — no substitution', () => {
    expect(certificationPoints('some-old-version')).toBeNull();
  });

  it('returns null for a missing/blank version', () => {
    expect(certificationPoints(undefined)).toBeNull();
    expect(certificationPoints(null)).toBeNull();
    expect(certificationPoints('')).toBeNull();
  });
});
