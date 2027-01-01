import { describe, it, expect } from 'vitest';
import {
  DOCUMENT_TYPES,
  DOCUMENT_TYPES_BY_ENTITY,
  ENTITY_TYPES,
  EXPIRING_SOON_DAYS,
  buildStoragePath,
  daysUntilDate,
  documentExpiryStatus,
  documentTypeLabel,
  entityTypeLabel,
  formatFileSize,
  operationsTabForEntityType,
  previewKind,
  sanitizeFileName,
} from '@/lib/facilityDocumentsData';

const FACILITY = 'f1d61413-85e3-4c62-affd-54f7503c799a';

describe('expiry flags', () => {
  // Callers pass todayLA() — the Pacific calendar date. These are the three
  // bands the UI colours: red once past, amber inside 60 days, nothing beyond.
  const today = '2026-08-07';

  it('returns null when a document has no expiration date', () => {
    expect(documentExpiryStatus(null, today)).toBeNull();
    expect(documentExpiryStatus('', today)).toBeNull();
  });

  it('flags a past expiration as expired', () => {
    expect(documentExpiryStatus('2026-08-06', today)).toEqual({ status: 'expired', days: -1 });
    expect(documentExpiryStatus('2025-01-01', today).status).toBe('expired');
  });

  it('treats expiring today as expiring, not expired', () => {
    expect(documentExpiryStatus(today, today)).toEqual({ status: 'expiring', days: 0 });
  });

  it('flags the whole 60-day window as expiring, and the day after as ok', () => {
    expect(documentExpiryStatus('2026-10-06', today))
      .toEqual({ status: 'expiring', days: EXPIRING_SOON_DAYS });
    expect(documentExpiryStatus('2026-10-07', today).status).toBe('ok');
  });

  it('ignores a timestamp suffix on the date', () => {
    expect(documentExpiryStatus('2026-08-06T00:00:00+00:00', today).status).toBe('expired');
  });

  it('does not shift across a month boundary', () => {
    // The date maths runs in UTC on both sides, so an end-of-month date is not
    // pulled back a day the way a local-midnight Date would be.
    expect(daysUntilDate('2026-09-01', '2026-08-31')).toBe(1);
    expect(daysUntilDate('2026-01-01', '2025-12-31')).toBe(1);
  });
});

describe('storage paths', () => {
  it('follows {facility_id}/{entity_type}/{uuid}-{sanitized_file_name}', () => {
    const path = buildStoragePath(FACILITY, 'lease', 'Lease Agreement (2026).pdf');
    const [facilityId, entityType, key] = path.split('/');
    expect(facilityId).toBe(FACILITY);
    expect(entityType).toBe('lease');
    expect(key.endsWith('-Lease_Agreement__2026_.pdf')).toBe(true);
  });

  it('never repeats a key for the same file name', () => {
    const a = buildStoragePath(FACILITY, 'general', 'scan.pdf');
    const b = buildStoragePath(FACILITY, 'general', 'scan.pdf');
    expect(a).not.toBe(b);
  });

  it('strips characters a storage key will not take', () => {
    expect(sanitizeFileName('LIC 809 – 4/12/26.pdf')).toBe('LIC_809___4_12_26.pdf');
    expect(sanitizeFileName('')).toBe('file');
    expect(sanitizeFileName(undefined)).toBe('file');
  });
});

describe('preview kind', () => {
  it('picks pdf from the mime type or the extension', () => {
    expect(previewKind({ mime_type: 'application/pdf' })).toBe('pdf');
    expect(previewKind({ file_name: 'coi.PDF' })).toBe('pdf');
  });

  it('picks image from the mime type or the extension', () => {
    expect(previewKind({ mime_type: 'image/png' })).toBe('image');
    expect(previewKind({ file_name: 'clearance.JPEG' })).toBe('image');
  });

  it('falls back to other for anything the browser will not render', () => {
    expect(previewKind({ mime_type: 'application/vnd.ms-excel', file_name: 'rates.xls' })).toBe('other');
    expect(previewKind({})).toBe('other');
  });
});

describe('labels and option lists', () => {
  it('maps every entity_type to a source-tab label', () => {
    for (const t of ENTITY_TYPES) {
      expect(entityTypeLabel(t)).not.toBe(t);
    }
    expect(entityTypeLabel('general')).toBe('Uploaded directly');
    expect(entityTypeLabel('licensing_visit')).toBe('Licensing visit');
  });

  it('sends every record-bearing entity_type to an Operations sub-tab', () => {
    for (const t of ENTITY_TYPES.filter(t => t !== 'general' && t !== 'tax' && t !== 'company_filing' && t !== 'anthem')) {
      expect(operationsTabForEntityType(t)).toBeTruthy();
    }
    // 'general' documents live in the Documents tab itself — no owning sub-tab,
    // which is what stops the Documents table rendering a dead link for them.
    expect(operationsTabForEntityType('general')).toBeNull();
    // 'tax' documents live on the care-home Taxes tab, also not an Operations sub-tab.
    expect(operationsTabForEntityType('tax')).toBeNull();
    expect(operationsTabForEntityType('company_filing')).toBeNull();
  });

  it('offers only document types the CHECK constraint accepts', () => {
    for (const [entity, types] of Object.entries(DOCUMENT_TYPES_BY_ENTITY)) {
      expect(ENTITY_TYPES).toContain(entity);
      for (const t of types) expect(DOCUMENT_TYPES).toContain(t);
    }
  });

  it('labels an uncategorised document rather than rendering blank', () => {
    expect(documentTypeLabel(null)).toBe('Uncategorised');
    expect(documentTypeLabel('lic500')).toBe('LIC 500');
  });
});

describe('file sizes', () => {
  it('formats bytes, KB and MB', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2 KB');
    expect(formatFileSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('shows a dash for a missing or zero size', () => {
    expect(formatFileSize(null)).toBe('—');
    expect(formatFileSize(0)).toBe('—');
  });
});

describe('payment proof and clipboard', () => {
  it('offers payment_proof on the maintenance tab and allows it in the CHECK list', async () => {
    const m = await import('@/lib/facilityDocumentsData');
    expect(m.DOCUMENT_TYPES).toContain('payment_proof');
    expect(m.DOCUMENT_TYPES_BY_ENTITY.maintenance).toEqual(expect.arrayContaining(['invoice', 'payment_proof']));
    expect(m.documentTypeLabel('payment_proof')).toMatch(/Zelle/);
  });

  it('names a pasted screenshot and ignores text-only clipboards', async () => {
    const { filesFromClipboard } = await import('@/lib/facilityDocumentsData');
    const png = new File(['x'], 'image.png', { type: 'image/png' });
    const ev = { clipboardData: { items: [{ kind: 'file', getAsFile: () => png }] } };
    const out = filesFromClipboard(ev, new Date('2026-12-22T20:30:00Z'));
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('pasted-20261222203000.png');
    expect(filesFromClipboard({ clipboardData: { items: [{ kind: 'string' }] } })).toEqual([]);
  });

  it('the pay-request migration only adds payment_proof and one gated function', async () => {
    const fs = await import('node:fs');
    const sql = fs.readFileSync('supabase/migrations/20261223131700_maintenance_log_pay_request.sql', 'utf8');
    expect(sql).toMatch(/can_use_facility_ops_records\(\)/);
    expect(sql).toMatch(/revoke all on function public\.maintenance_log_request_payment\(uuid\) from public, anon/);
    expect(sql).not.toMatch(/accounting_payment|check_register|contractor_payment|billing_profile|accounting_invoice/);
  });
});
