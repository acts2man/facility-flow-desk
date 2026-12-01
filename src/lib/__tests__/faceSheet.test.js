import { describe, it, expect } from 'vitest';
import { formatPlainDate, calcAgePlain, policyDisplayName, faceSheetContactRows } from '@/lib/faceSheetFormat';
import { codeStatusLabel, CODE_STATUS_OPTIONS } from '@/lib/codeStatus';
import { canAccess } from '@/lib/permissions';

// The face sheet renders `date` columns — plain calendar dates with no instant
// attached. Any UTC round-trip shifts them a day for a west-coast reader, so the
// formatter must read the literal Y-M-D parts and nothing else.
describe('formatPlainDate', () => {
  it('formats a date column as "Mon D, YYYY"', () => {
    expect(formatPlainDate('1940-05-03')).toBe('May 3, 1940');
    expect(formatPlainDate('2026-12-31')).toBe('Dec 31, 2026');
  });

  it('does not shift the day for a date that UTC parsing would roll back', () => {
    // new Date('2026-01-01') is UTC midnight → Dec 31 2025 in Pacific.
    expect(formatPlainDate('2026-01-01')).toBe('Jan 1, 2026');
  });

  it('returns null for empty / unparseable values so callers render "Not on file"', () => {
    expect(formatPlainDate(null)).toBeNull();
    expect(formatPlainDate('')).toBeNull();
    expect(formatPlainDate('not a date')).toBeNull();
    expect(formatPlainDate('2026-13-01')).toBeNull();
  });
});

describe('calcAgePlain', () => {
  it('counts whole years elapsed', () => {
    expect(calcAgePlain('1940-05-03', '2026-07-30')).toBe(86);
  });

  it('does not credit a birthday that has not arrived yet', () => {
    expect(calcAgePlain('1940-12-25', '2026-07-30')).toBe(85);
  });

  it('credits the birthday on the day itself', () => {
    expect(calcAgePlain('1940-07-30', '2026-07-30')).toBe(86);
    expect(calcAgePlain('1940-07-31', '2026-07-30')).toBe(85);
  });

  it('returns null when the DOB is missing or nonsensical', () => {
    expect(calcAgePlain(null, '2026-07-30')).toBeNull();
    expect(calcAgePlain('1700-01-01', '2026-07-30')).toBeNull();
    expect(calcAgePlain('2030-01-01', '2026-07-30')).toBeNull();
  });
});

describe('policyDisplayName', () => {
  it('uses the custom name when policy_name is "Other" or blank', () => {
    expect(policyDisplayName({ policy_name: 'Other', policy_name_custom: 'Alignment' })).toBe('Alignment');
    expect(policyDisplayName({ policy_name: '', policy_name_custom: 'Alignment' })).toBe('Alignment');
  });

  it('uses policy_name otherwise', () => {
    expect(policyDisplayName({ policy_name: 'Kaiser', policy_name_custom: 'ignored' })).toBe('Kaiser');
  });

  it('returns null when neither is populated', () => {
    expect(policyDisplayName({ policy_name: 'Other', policy_name_custom: '' })).toBeNull();
    expect(policyDisplayName({})).toBeNull();
  });
});

describe('codeStatusLabel', () => {
  it('maps every constrained value to its label', () => {
    expect(codeStatusLabel('full_code')).toBe('Full Code');
    expect(codeStatusLabel('dnr')).toBe('DNR');
    expect(codeStatusLabel('polst_on_file')).toBe('POLST on File');
    expect(codeStatusLabel('unknown')).toBe('Unknown');
  });

  it('covers exactly the CHECK-constrained value set', () => {
    expect(CODE_STATUS_OPTIONS.map(o => o.value))
      .toEqual(['full_code', 'dnr', 'polst_on_file', 'unknown']);
  });

  it('returns null when nothing is on file (never a reassuring default)', () => {
    expect(codeStatusLabel(null)).toBeNull();
    expect(codeStatusLabel('')).toBeNull();
    expect(codeStatusLabel(undefined)).toBeNull();
  });
});

// The face sheet must be reachable by exactly the roles that can already open
// the resident profile — it is the same PHI, so it inherits the same gate.
describe('face-sheet route gating', () => {
  const PROFILE = '/residents/abc-123';
  const SHEET = '/residents/abc-123/face-sheet';
  const ROLES = [
    'app_manager', 'executive_director', 'office_manager', 'compliance_manager',
    'accounting_manager', 'resident_services_coordinator', 'placement_agent',
    'home_director', 'home_admin', 'caregiver', 'it_department', null,
  ];

  it('grants the face sheet to exactly the roles that can view the profile', () => {
    // Care-home seats get only the LIMITED care profile (limitedResidentView.js): the printable PHI
    // face sheet stays closed to them even though the profile route is open.
    const LIMITED = new Set(['home_admin', 'caregiver']);
    for (const role of ROLES) {
      if (LIMITED.has(role)) {
        expect(canAccess(role, 'user', SHEET, [], []), `role=${role}`).toBe(false);
        expect(canAccess(role, 'user', PROFILE, [], []), `role=${role}`).toBe(true);
        continue;
      }
      expect(canAccess(role, 'user', SHEET, [], []), `role=${role}`)
        .toBe(canAccess(role, 'user', PROFILE, [], []));
    }
  });

  it('still denies the profile (and therefore the face sheet) to caregivers', () => {
    expect(canAccess('caregiver', 'user', SHEET, [], [])).toBe(false);
  });
});

describe('faceSheetContactRows', () => {
  const contacts = [
    { id: 'b', name: 'Ann Lee', relationship: 'Daughter', type: 'family', phone: '916-555-0101', email: 'ann@example.com', notes: 'Call after 5pm', created_at: '2026-10-02T00:00:00Z' },
    { id: 'a', name: 'Bo Ray', relationship: null, type: 'mastercare_navigator', phone: null, email: null, notes: 'secret', created_at: '2026-10-01T00:00:00Z' },
  ];

  it('never carries notes onto the face sheet', () => {
    const rows = faceSheetContactRows(contacts);
    for (const r of rows) expect(r).not.toHaveProperty('notes');
    expect(JSON.stringify(rows)).not.toContain('Call after 5pm');
    expect(JSON.stringify(rows)).not.toContain('secret');
  });

  it('lists every contact, oldest first, with the type label', () => {
    const rows = faceSheetContactRows(contacts);
    expect(rows.map(r => r.id)).toEqual(['a', 'b']);
    expect(rows[0].type).toBe('MasterCare Navigator');
    expect(rows[1]).toEqual({ id: 'b', name: 'Ann Lee', relationship: 'Daughter', type: 'Family', phone: '916-555-0101', email: 'ann@example.com' });
  });

  it('returns [] for no contacts', () => {
    expect(faceSheetContactRows(null)).toEqual([]);
    expect(faceSheetContactRows([])).toEqual([]);
  });
});
