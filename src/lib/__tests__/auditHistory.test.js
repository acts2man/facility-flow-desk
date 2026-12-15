import { describe, it, expect } from 'vitest';
import {
  formatPacificDateTime, auditActor, describeAuditChanges, auditSummaryText,
  buildNameByEmail, fetchAuditPage, SYSTEM_TOOLTIP,
} from '@/lib/auditHistory';

// Shapes copied from the live list_audit_log output for Reese Thornbury's
// billing profile 72a8c35f-… (Sept 2026).
const payerEdit = {
  action: 'update', source: 'user', entity_type: 'billing_profile',
  actor_email: 'bookkeeping.department02@gmail.com', actor_name: 'Desiree Morales',
  occurred_at: '2026-09-14T10:49:06.984553-07:00',
  field_changes: {
    pay_terms: { new: 'net_30', old: 'net_15' },
    payer_name: { new: 'Charity (Subsidy)', old: "Private Pay (Resident's Portion)" },
    payer_type: { new: 'Other', old: 'PrivatePay' },
    billing_type: { new: 'supplemental', old: 'private_pay' },
    payer_alias_id: { new: 'e615…', old: '8b9b…' },
  },
  details: [
    { label: 'Resident', value: 'Reese Thornbury' },
    { label: 'Rate', value: '$0.00' },
    { label: 'Status', value: 'Active' },
    { label: 'Pay terms', value: 'net_15 → net_30' },
    { label: 'Payer name', value: "Private Pay (Resident's Portion) → Charity (Subsidy)" },
    { label: 'Payer type', value: 'PrivatePay → Other' },
    { label: 'Billing type', value: 'private_pay → supplemental' },
    { label: 'Payer', value: "Private Pay (Resident's Portion) → Charity (Subsidy)" },
  ],
};

describe('describeAuditChanges', () => {
  it('lists only changed fields, Payer first, deduped, codes humanized', () => {
    const { kind, lines } = describeAuditChanges(payerEdit);
    expect(kind).toBe('changes');
    expect(lines).toEqual([
      { label: 'Payer', value: "Private Pay (Resident's Portion) → Charity (Subsidy)" },
      { label: 'Pay terms', value: 'net 15 → net 30' },
      { label: 'Payer type', value: 'PrivatePay → Other' },
      { label: 'Billing type', value: 'private pay → supplemental' },
    ]);
  });

  it('null field_changes on an update reads "Saved with no changes"', () => {
    const row = { ...payerEdit, field_changes: null };
    expect(describeAuditChanges(row).kind).toBe('no_changes');
    expect(auditSummaryText(row)).toBe('Updated billing profile — Saved with no changes');
  });

  it('ignores bookkeeping-only saves', () => {
    const row = { action: 'update', field_changes: { last_edited_at: { old: 'a', new: 'b' } } };
    expect(describeAuditChanges(row).kind).toBe('no_changes');
  });

  it('falls back to field_changes when the RPC sent no details', () => {
    const row = {
      action: 'update', entity_type: 'billing_profile', details: null,
      field_changes: {
        recurring_enabled: { old: true, new: false },
        rate_amount: { old: 500, new: 0 },
        next_invoice_date: { old: '2026-09-20', new: '2026-10-20' },
      },
    };
    expect(describeAuditChanges(row).lines).toEqual([
      { label: 'Recurring', value: 'Yes → No' },
      { label: 'Rate', value: '$500.00 → $0.00' },
      { label: 'Next invoice date', value: 'Sep 20, 2026 → Oct 20, 2026' },
    ]);
  });

  it('summarizes an insert from details, without the resident line', () => {
    const row = {
      action: 'insert', entity_type: 'billing_profile', field_changes: { id: 'x' },
      details: [
        { label: 'Resident', value: 'Reese Thornbury' },
        { label: 'Payer', value: "Private Pay (Resident's Portion)" },
        { label: 'Rate', value: '$500.00' },
      ],
    };
    const d = describeAuditChanges(row);
    expect(d.kind).toBe('snapshot');
    expect(d.lines.map(l => l.label)).toEqual(['Payer', 'Rate']);
  });
});

// Live row: invoice LLC0007-INV-2026-0072, Sept 24 2026, Desiree's login.
const deliveredRow = {
  action: 'update', source: 'user', entity_type: 'accounting_invoice',
  actor_email: 'bookkeeping.department02@gmail.com',
  field_changes: {
    notes: { old: 'Auto-generated monthly invoice', new: 'Auto-generated monthly invoice |' },
    delivered_at: { old: null, new: '2026-09-24T13:43:20.203431-07:00' },
    delivered_by: { old: null, new: 'Jackee' },
    last_edited_at: { old: '2026-09-20T06:00:00-07:00', new: '2026-09-24T13:43:20-07:00' },
    delivery_status: { old: 'manual_delivery_required', new: 'manual_delivered' },
  },
  details: [
    { label: 'Status', value: 'Void' },
    { label: 'Delivered by', value: 'Jackee' },
    { label: 'Delivery status', value: 'manual_delivery_required → manual_delivered' },
  ],
};

describe('manual delivery (typed delivered_by name)', () => {
  const names = buildNameByEmail([{ email: 'bookkeeping.department02@gmail.com', first_name: 'Desiree', last_name: 'Morales' }]);

  it('folds delivered_by + delivery_status + delivered_at into one sentence credited to the login', () => {
    const recordedBy = auditActor(deliveredRow, names).label;
    expect(recordedBy).toBe('Desiree Morales');
    const { lines } = describeAuditChanges(deliveredRow, { recordedBy });
    expect(lines[0]).toEqual({ label: null, value: 'Marked as delivered by Jackee (recorded by Desiree Morales)' });
    expect(lines.map(l => l.label)).toEqual([null, 'Notes']);
  });

  it('describes a name change', () => {
    const row = { action: 'update', field_changes: { delivered_by: { old: 'Jackee', new: 'Jackee Pratt' } } };
    expect(describeAuditChanges(row, { recordedBy: 'Alyssa Kerswell' }).lines).toEqual([
      { label: null, value: 'Delivery changed from Jackee to Jackee Pratt (recorded by Alyssa Kerswell)' },
    ]);
  });

  it('keeps delivery_status as its own line when it is not manual_delivered', () => {
    const row = { action: 'update', field_changes: {
      delivered_by: { old: null, new: 'Jackee' },
      delivery_status: { old: 'manual_delivery_required', new: 'emailed' },
    } };
    expect(describeAuditChanges(row, { recordedBy: 'X' }).lines.map(l => l.label)).toEqual([null, 'Delivery status']);
  });
});

describe('who (auditActor)', () => {
  const names = buildNameByEmail([
    { email: 'Bookkeeping.Department02@gmail.com', first_name: 'Desiree', last_name: 'Morales' },
    { email: 'sacramentoseniorcare1@gmail.com', first_name: 'Alyssa', last_name: 'Kerswell' },
  ]);
  it('shows the login owner full name, email as tooltip', () => {
    expect(auditActor(payerEdit, names)).toEqual({
      kind: 'person', label: 'Desiree Morales', tooltip: 'bookkeeping.department02@gmail.com',
    });
    expect(auditActor({ source: 'app', actor_email: 'sacramentoseniorcare1@gmail.com' }, names).label).toBe('Alyssa Kerswell');
  });
  it('falls back to the email when no user_profile matches', () => {
    expect(auditActor({ source: 'crm', actor_email: 'nobody@x.com' }, names).label).toBe('nobody@x.com');
  });
  it('System only for system/automation with no email', () => {
    for (const source of ['system', 'automation']) {
      expect(auditActor({ source, actor_email: null, actor_name: 'System / Automation' })).toEqual({
        kind: 'system', label: 'System', tooltip: SYSTEM_TOOLTIP,
      });
    }
  });
  it('anything else with no email is Unknown, never System', () => {
    for (const source of ['user', 'app', 'crm', null]) {
      expect(auditActor({ source, actor_email: null }).label).toBe('Unknown (no user recorded)');
    }
  });
  it('formats in Pacific time', () => {
    // 17:49 UTC = 10:49 AM PDT
    expect(formatPacificDateTime('2026-09-14T17:49:06Z')).toMatch(/^Sep 14, 2026, 10:49\sAM PDT$/);
  });
});

describe('fetchAuditPage (All / People only / System only)', () => {
  const t = (h) => `2026-09-2${h}T10:00:00-07:00`;
  const db = {
    app: [{ id: 'a1', occurred_at: t(8) }, { id: 'a2', occurred_at: t(2) }],
    user: [{ id: 'u1', occurred_at: t(6) }],
    crm: [],
    system: [{ id: 's1', occurred_at: t(7) }],
    automation: [{ id: 'm1', occurred_at: t(5) }, { id: 'm2', occurred_at: t(1) }],
  };
  const calls = [];
  const invoke = async (p) => {
    calls.push(p);
    const src = p.source ? [p.source] : Object.keys(db);
    const all = src.flatMap(s => db[s]).sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at));
    return { total_count: all.length, rows: all.slice(p.offset, p.offset + p.limit) };
  };

  it('people = app+user+crm merged newest first, paginated', async () => {
    const p1 = await fetchAuditPage(invoke, { resident_id: 'r' }, 'people', 2, 0);
    expect(p1.total_count).toBe(3);
    expect(p1.rows.map(r => r.id)).toEqual(['a1', 'u1']);
    const p2 = await fetchAuditPage(invoke, { resident_id: 'r' }, 'people', 2, 2);
    expect(p2.rows.map(r => r.id)).toEqual(['a2']);
  });
  it('system = system+automation', async () => {
    const r = await fetchAuditPage(invoke, {}, 'system', 10, 0);
    expect(r.rows.map(x => x.id)).toEqual(['s1', 'm1', 'm2']);
  });
  it('a pinned source outside the group yields nothing; inside it, just that source', async () => {
    expect((await fetchAuditPage(invoke, { source: 'user' }, 'system', 10, 0)).rows).toEqual([]);
    expect((await fetchAuditPage(invoke, { source: 'user' }, 'people', 10, 0)).rows.map(r => r.id)).toEqual(['u1']);
  });
  it('all = one call with the params as given', async () => {
    calls.length = 0;
    const r = await fetchAuditPage(invoke, {}, 'all', 3, 0);
    expect(calls).toHaveLength(1);
    expect(r.total_count).toBe(6);
  });
});
