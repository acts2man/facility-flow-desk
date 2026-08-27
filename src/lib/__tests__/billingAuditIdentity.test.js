import { describe, it, expect, vi, beforeEach } from 'vitest';

// `performed_by` is a display NAME — not unique, editable, untraceable. These
// tests pin the identity columns that make a billing audit row answer "who did
// this" with certainty, and pin the two properties that must never regress:
// the write stays purely additive, and it never blocks the billing action.

const h = vi.hoisted(() => ({
  rows: [],
  me: vi.fn(),
  createFails: false,
}));

vi.mock('@/api/base44Client', () => ({
  base44: {
    auth: { me: h.me },
    entities: {
      BillingAuditLog: {
        create: vi.fn(async (row) => {
          if (h.createFails) throw new Error('insert rejected');
          h.rows.push(row);
          return row;
        }),
      },
    },
  },
}));

import { logBillingAudit, auditActorFields, resetAuditIdentityCache } from '@/lib/billingAudit';

const SESSION = {
  id: '11111111-2222-3333-4444-555555555555',
  email: 'desiree@sacseniorcarecrm.com',
  first_name: 'Desiree',
  last_name: 'Morales',
};

const EVENT = {
  resident_id: 'res-1',
  entity_type: 'Invoice',
  entity_id: 'inv-1',
  action: 'payment_posted',
  performed_by: 'Desiree Morales',
};

beforeEach(() => {
  h.rows.length = 0;
  h.createFails = false;
  h.me.mockReset();
  h.me.mockResolvedValue(SESSION);
  resetAuditIdentityCache();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('logBillingAudit — identity capture', () => {
  it('populates email and id from the authenticated session with no call-site change', async () => {
    await logBillingAudit({ ...EVENT });
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].performed_by_email).toBe('desiree@sacseniorcarecrm.com');
    expect(h.rows[0].performed_by_id).toBe(SESSION.id);
  });

  it('leaves performed_by exactly as the caller passed it (purely additive)', async () => {
    await logBillingAudit({ ...EVENT });
    expect(h.rows[0].performed_by).toBe('Desiree Morales');
  });

  it('still falls back to "Unknown" for performed_by when the caller omits it', async () => {
    await logBillingAudit({ ...EVENT, performed_by: undefined });
    expect(h.rows[0].performed_by).toBe('Unknown');
    // ...but identity is captured anyway, so the row is still traceable.
    expect(h.rows[0].performed_by_email).toBe('desiree@sacseniorcarecrm.com');
  });

  it('honours explicitly-passed identity without hitting the session', async () => {
    await logBillingAudit({
      ...EVENT,
      performed_by_email: 'nina@sacseniorcarecrm.com',
      performed_by_id: '99999999-8888-7777-6666-555555555555',
    });
    expect(h.me).not.toHaveBeenCalled();
    expect(h.rows[0].performed_by_email).toBe('nina@sacseniorcarecrm.com');
    expect(h.rows[0].performed_by_id).toBe('99999999-8888-7777-6666-555555555555');
  });

  it('treats an explicit null as "no human behind this write"', async () => {
    await logBillingAudit({ ...EVENT, performed_by_email: null, performed_by_id: null });
    expect(h.me).not.toHaveBeenCalled();
    expect(h.rows[0].performed_by_email).toBeNull();
    expect(h.rows[0].performed_by_id).toBeNull();
  });

  it('caches the session identity across writes made in a loop', async () => {
    await logBillingAudit({ ...EVENT });
    await logBillingAudit({ ...EVENT });
    await logBillingAudit({ ...EVENT });
    expect(h.rows).toHaveLength(3);
    expect(h.me).toHaveBeenCalledTimes(1);
    expect(h.rows[2].performed_by_email).toBe('desiree@sacseniorcarecrm.com');
  });

  it('de-dupes concurrent lookups into a single session read', async () => {
    await Promise.all([
      logBillingAudit({ ...EVENT }),
      logBillingAudit({ ...EVENT }),
    ]);
    expect(h.me).toHaveBeenCalledTimes(1);
  });
});

describe('logBillingAudit — degradation', () => {
  it('writes the row with null identity when the session read fails', async () => {
    h.me.mockRejectedValue({ status: 401 });
    await logBillingAudit({ ...EVENT });
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].performed_by).toBe('Desiree Morales');
    expect(h.rows[0].performed_by_email).toBeNull();
    expect(h.rows[0].performed_by_id).toBeNull();
  });

  it('drops a non-uuid id rather than losing the whole audit row', async () => {
    h.me.mockResolvedValue({ ...SESSION, id: 'not-a-uuid' });
    await logBillingAudit({ ...EVENT });
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].performed_by_id).toBeNull();
    expect(h.rows[0].performed_by_email).toBe('desiree@sacseniorcarecrm.com');
  });

  it('never throws when the audit insert itself fails — the billing action must not be blocked', async () => {
    h.createFails = true;
    await expect(logBillingAudit({ ...EVENT })).resolves.toBeUndefined();
  });

  it('never throws when the session read rejects with a non-Error value', async () => {
    h.me.mockRejectedValue('boom');
    await expect(logBillingAudit({ ...EVENT })).resolves.toBeUndefined();
    expect(h.rows).toHaveLength(1);
  });
});

describe('auditActorFields', () => {
  it('builds all three columns from a user already in hand', () => {
    expect(auditActorFields(SESSION)).toEqual({
      performed_by: 'Desiree Morales',
      performed_by_email: 'desiree@sacseniorcarecrm.com',
      performed_by_id: SESSION.id,
    });
  });

  it('degrades to nulls for a missing user without throwing', () => {
    expect(auditActorFields(null)).toEqual({
      performed_by: 'Unknown User',
      performed_by_email: null,
      performed_by_id: null,
    });
  });
});
