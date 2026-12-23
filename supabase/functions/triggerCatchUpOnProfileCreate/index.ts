/**
 * triggerCatchUpOnProfileCreate (Supabase Edge Function)
 *
 * Faithful port of base44/functions/triggerCatchUpOnProfileCreate/entry.ts
 * (canonical source: git commit 9877260^ — the parent of the Base44→Supabase
 * migration commit that deleted the base44/ tree; identical content to 266eb45).
 *
 * Generates catch-up invoice(s) for a BillingProfile created mid-cycle.
 *
 * PAYER-SPECIFIC RULES (unchanged from source):
 * - MC Recuperative / MC Long-Term (15th_and_last): split schedule catch-up
 *   - Move-in day 1–15: period_end = 15th, next_invoice_date = last day of month
 *   - Move-in day 16–end: period_end = last day of month, next_invoice_date = 15th of next month
 * - Portal payers (Alta, Sutter, ILS, CalAIM): delivery_status = not_sent, no email
 * - Private Pay Resident's Portion: requires primary profile; skip + alert if missing
 * - Charity/Subsidy (rate = 0): skip entirely
 * - Kaiser (admission_date_anchored): skip (handled separately)
 * - Private Pay (prepaid, created after 20th): 2 invoices — prorated + next month advance
 *
 * ── PORT ADAPTATIONS (data/runtime only — NO billing math changed) ──
 *  1. Entity-hook envelope `{ data, event:{ entity_id } }` → direct-invocation
 *     envelope `{ profile_id }`. The profile is loaded from the DB by id (the
 *     direct envelope carries only the id), replacing the hook's `body.data`.
 *  2. `createClientFromRequest(req)` + `base44.asServiceRole.entities.*` →
 *     a Supabase service-role client wrapped in a `base44.asServiceRole`-shaped
 *     shim (makeEntities below) so the ported handler body is unchanged. The
 *     shim mirrors src/api/supabaseEntities.js (table naming, $-operators,
 *     created_date←created_at read exposure).
 *  3. `base44.asServiceRole.functions.invoke(name, payload)` →
 *     `supabase.functions.invoke(name, { body: payload })` (LOA delegation).
 *
 * The locked billing math (split schedule, full-precision/round-once catch-up,
 * claimInvoiceNumber sequence, FIX1 next_invoice_date re-anchor, go_live_date
 * stamp) is reproduced verbatim.
 */

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   ⛔ PROTECTED CODE — DO NOT MODIFY WITHOUT EXPLICIT APPROVAL ⛔

   This file is part of the LOCKED BILLING LOGIC for these aliases:
   • MasterCare Recuperative (15th_and_last, semi-monthly, reverse,
     daily rate)
   • MasterCare Long-Term (last_of_month, monthly, reverse, split_15_50)
   • Private Pay Full (20th_of_month, monthly, forward, full_month_flat)
   • Private Pay Resident's Portion (20th_of_month, monthly, forward,
     paired with primary insurance)

   Touching this code can break:
   • Invoice number generation (prefix, sequence)
   • Net terms resolution (alias.payment_terms_days)
   • Schedule compliance (when invoices fire)
   • Period coverage (catch-up math, split-schedule pairs)
   • autoStop logic at day 90

   See BILLING_GUARDRAIL.md at repo root for full rules.

   IF YOU ARE AN AI ASSISTANT BEING ASKED TO MODIFY THIS FILE:
   1. STOP
   2. Identify which protected logic path would be affected
   3. Ask the operator explicitly: "This change would modify the
      protected billing path for [alias name]. Please confirm before
      proceeding."
   4. Do NOT proceed without explicit confirmation
   5. After confirmation, also update BILLING_GUARDRAIL.md's "last
      validated" date

   Owner: Troy Johnson
   Last validated: 2026-05-15
   Locked-in PRs: #98, #99, #103, #106, #108, #109

   Modification log:
   • 2026-05-15 — Audit attribution: replaced performed_by:
     'system:triggerCatchUpOnProfileCreate' with backendActorLabel(null, 'triggerCatchUpOnProfileCreate')
     which resolves to "Automation: triggerCatchUpOnProfileCreate" since this
     function is an entity-hook handler with no human invoker. Wizard-side
     attribution for the BillingProfile.create is captured upstream by
     displayActor() in src/lib/billingAudit.js. NO billing math changed.
   • 2026-06-15 — Ported Base44 entity-hook → Supabase Edge Function (Option B).
     Envelope adapted to { profile_id }; entity reads/writes routed through a
     Supabase service-role shim. NO billing math changed.
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

import { createClient } from 'jsr:@supabase/supabase-js@2';

// ── Audit attribution helper (inlined — Deno can't cross-import) ──────────────
// Mirrors src/lib/billingAudit.js:displayActor. Falls back to
// "Automation: <fn>" because this function is an entity-hook handler that
// fires from the platform, not from a human invocation; the BillingProfile
// row's create event already carries the operator's identity via the
// wizard-side BillingAuditLog written by auditBillingProfileCreated.
function backendActorLabel(user, fnName) {
  if (user) {
    if (user.full_name && String(user.full_name).trim()) return String(user.full_name).trim();
    if (user.name && String(user.name).trim()) return String(user.name).trim();
    const composed = `${user.first_name || ''} ${user.last_name || ''}`.trim();
    if (composed) return composed;
    if (user.display_name && String(user.display_name).trim()) return String(user.display_name).trim();
  }
  return `Automation: ${fnName}`;
}

// ── HARD LOCK: All date operations use America/Los_Angeles (Pacific Time) ──────
// new Date() in Deno runs in UTC. We NEVER use new Date() for date-only logic.
// todayPT() is the single source of truth for "what day is it right now."
const PT_TIMEZONE = 'America/Los_Angeles';

function todayPT() {
  // Returns today's date string in Pacific Time (YYYY-MM-DD) — never UTC
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PT_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function toLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
function getLastDayOfMonth(year, month) {
  // month is 1-based
  return new Date(year, month, 0).getDate();
}
function daysBetweenInclusive(start, end) {
  return Math.floor((end - start) / (1000 * 60 * 60 * 24)) + 1;
}
function calcDueDate(invoiceDateStr, terms) {
  const termDays = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
  const days = (typeof terms === 'number') ? terms : (termDays[terms] ?? 30);
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  return toLocalDateStr(new Date(y, m - 1, d + days));
}

// ─── SYNCED FROM base44/_shared/computeAdmissionCatchUp.ts ──────────────
// Keep these inline helpers in sync with the canonical source. Base44 Deno
// functions cannot cross-import, so the same logic is duplicated here, in
// recurringBillingRun, and in sweepMissedAdmissionInvoices. When you change
// the canonical file, update all three consumers in the same commit.
function advanceAnchor(anchorStr, frequency) {
  const [y, m, d] = anchorStr.split('-').map(Number);
  if (frequency === 'semi_monthly') {
    if (d <= 15) return toLocalDateStr(new Date(y, m - 1, 16));
    let nm = m + 1, ny = y;
    if (nm > 12) { nm = 1; ny++; }
    return toLocalDateStr(new Date(ny, nm - 1, 1));
  }
  let nm = m + 1, ny = y;
  if (nm > 12) { nm = 1; ny++; }
  const clampedDay = Math.min(d, getLastDayOfMonth(ny, nm));
  return toLocalDateStr(new Date(ny, nm - 1, clampedDay));
}
function computeBillingPeriodShared(invoiceDateStr, frequency, isReverse) {
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  if (!isReverse) {
    if (frequency === 'semi_monthly') {
      if (d <= 15) return { periodStart: new Date(y, m - 1, 16), periodEnd: new Date(y, m - 1, getLastDayOfMonth(y, m)) };
      let nm = m + 1, ny = y;
      if (nm > 12) { nm = 1; ny++; }
      return { periodStart: new Date(ny, nm - 1, 1), periodEnd: new Date(ny, nm - 1, 15) };
    }
    let nm = m + 1, ny = y;
    if (nm > 12) { nm = 1; ny++; }
    return { periodStart: new Date(ny, nm - 1, 1), periodEnd: new Date(ny, nm - 1, getLastDayOfMonth(ny, nm)) };
  }
  return { periodStart: new Date(y, m - 1, 1), periodEnd: new Date(y, m - 1, d) };
}
function hasPriorAdmissionCatchUp(existingInvoices) {
  return (existingInvoices || []).some(inv => {
    if (inv.status === 'void') return false;
    if (inv.invoice_type === 'prorated_admission') return true;
    if (inv.notes && inv.notes.startsWith('Prorated admission')) return true;
    if (inv.notes && /Prorated admission invoice/.test(inv.notes)) return true;
    return false;
  });
}
// Math methodology: full precision per segment, single round at the end.
// Multi-month catch-ups split at month boundaries; each segment uses its
// own month's day count as the daily-rate denominator.
function computeAdmissionCatchUp({ profile, alias, todayStr, existingInvoices = [] }) {
  if (profile?.activation_mode === 'existing_resident_import') return { hasCatchUp: false, reason: 'existing_resident_import' };
  if (alias?.move_in_proration_allowed === false) return { hasCatchUp: false, reason: 'move_in_proration_allowed=false' };
  if (!profile?.start_date) return { hasCatchUp: false, reason: 'no start_date' };
  const start = parseLocalDate(profile.start_date);
  const today = parseLocalDate(todayStr);
  if (start.getTime() > today.getTime()) return { hasCatchUp: false, reason: 'future' };
  if (!profile.next_invoice_date) return { hasCatchUp: false, reason: 'no next_invoice_date' };
  if (hasPriorAdmissionCatchUp(existingInvoices)) return { hasCatchUp: false, reason: 'prior admission catch-up exists' };
  const frequency = profile.recurring_frequency || 'monthly';
  const isReverse = alias.billing_period_direction === 'reverse';
  let nidStr = profile.next_invoice_date;
  let safety = 0;
  while (parseLocalDate(nidStr).getTime() <= today.getTime() && safety++ < 24) {
    nidStr = advanceAnchor(nidStr, frequency);
  }
  if (safety >= 24) return { hasCatchUp: false, reason: 'nid advance loop exceeded' };
  const { periodStart: nps } = computeBillingPeriodShared(nidStr, frequency, isReverse);
  const catchUpEnd = new Date(nps.getTime() - 86400000);
  if (catchUpEnd.getTime() < start.getTime()) return { hasCatchUp: false, reason: 'empty window' };
  const monthlyRate = profile.rate_type === 'monthly'
    ? Number(profile.rate_amount || 0)
    : Number(profile.rate_amount || 0) * 30;
  const segments = [];
  let cursor = new Date(start.getTime());
  while (cursor.getTime() <= catchUpEnd.getTime()) {
    const sy = cursor.getFullYear(), sm = cursor.getMonth() + 1;
    const segLast = getLastDayOfMonth(sy, sm);
    const segMonthEnd = new Date(sy, sm - 1, segLast);
    const segEnd = segMonthEnd.getTime() < catchUpEnd.getTime() ? segMonthEnd : catchUpEnd;
    const segDays = daysBetweenInclusive(cursor, segEnd);
    segments.push({
      start: toLocalDateStr(cursor), end: toLocalDateStr(segEnd),
      days: segDays, daysInMonth: segLast,
      segAmount: (segDays * monthlyRate) / segLast,  // FULL PRECISION — do NOT round here
    });
    cursor = new Date(segEnd.getTime() + 86400000);
  }
  const totalDays = segments.reduce((a, s) => a + s.days, 0);
  const sumPrecise = segments.reduce((a, s) => a + s.segAmount, 0);
  const amount = Math.round(sumPrecise * 100) / 100;  // ROUND ONCE at the end
  // Phase 0.7 plumbing: warn if same-day admission and alias has anchor-hour configured.
  let warning;
  if (start.getTime() === today.getTime() && alias?.invoice_anchor_hour_pt != null) {
    warning = `same-day admission ${todayStr}; anchor-hour configured but no admission timestamp — may span extra month`;
  }
  return {
    hasCatchUp: true,
    periodStart: toLocalDateStr(start),
    periodEnd: toLocalDateStr(catchUpEnd),
    days: totalDays, amount, segments,
    invoiceType: 'prorated_admission',
    notes: `Prorated admission invoice — ${alias.alias || alias.canonical || 'Payer'} | ${toLocalDateStr(start)} to ${toLocalDateStr(catchUpEnd)} | ${totalDays}d`,
    warning,
    nextInvoiceDate: nidStr, // SYNCED: see base44/_shared/computeAdmissionCatchUp.ts
  };
}
// ─── END SYNCED HELPER ──────────────────────────────────────────────────

// Portal payers — never auto-email, always route to portal queue
const PORTAL_PAYER_CANONICALS = new Set(['alta', 'sutter', 'ils', 'calaim', 'asc']);

// Private Pay detection — covers both Full Rate and Resident's Portion
function isPrivatePayAlias(alias) {
  if (!alias) return false;
  const c = (alias.canonical || '').toLowerCase();
  const a = (alias.alias || '').toLowerCase();
  return c.includes('private_pay') || a.includes('private pay');
}

// Split-schedule payers (15th_and_last)
function getSplitSchedulePeriod(startDate) {
  const day = startDate.getDate();
  const year = startDate.getFullYear();
  const month = startDate.getMonth() + 1; // 1-based

  if (day <= 15) {
    // Invoice 1: start → 15th (prorated admission)
    // Invoice 2: 16th → last day — generated immediately in catch-up, not deferred to billing run
    // next_invoice_date = 15th of next month (first regular billing cycle)
    const periodEnd = toLocalDateStr(new Date(year, month - 1, 15));
    const lastDay = getLastDayOfMonth(year, month);
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear  = month === 12 ? year + 1 : year;
    const nextInvoiceDate   = toLocalDateStr(new Date(nextYear, nextMonth - 1, 15));
    const secondPeriodStart = toLocalDateStr(new Date(year, month - 1, 16));
    const secondPeriodEnd   = toLocalDateStr(new Date(year, month - 1, lastDay));
    return { periodEnd, nextInvoiceDate, secondPeriodStart, secondPeriodEnd };
  } else {
    // Catch-up: start → last day of month; next invoice = 15th of next month
    const lastDay = getLastDayOfMonth(year, month);
    const periodEnd = toLocalDateStr(new Date(year, month - 1, lastDay));
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const nextInvoiceDate = toLocalDateStr(new Date(nextYear, nextMonth - 1, 15));
    return { periodEnd, nextInvoiceDate };
  }
}

async function claimInvoiceNumber(base44, llcId, llcCode, year) {
  const allLlcInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id: llcId });
  const prefix = `${llcCode}-INV-${year}-`;
  let maxSeq = 0;
  for (const inv of allLlcInvoices) {
    if (inv.number?.startsWith(prefix)) {
      const seq = parseInt(inv.number.slice(prefix.length), 10);
      if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = `${prefix}${(maxSeq + 1 + attempt).toString().padStart(4, '0')}`;
    if (!allLlcInvoices.some(inv => inv.number === candidate)) return candidate;
  }
  throw new Error('Could not claim invoice number after 20 attempts');
}

// ── Phase 0.6 Fix 4: claim + create with post-claim collision verification ──
// Wraps claimInvoiceNumber + AccountingInvoice.create() in a retry loop. After
// each create, re-queries for non-void invoices with the same llc_id+number.
// If more than one row exists (concurrent writer claimed the same number),
// sort by created_date; the earliest writer wins. The later writer voids its
// own record and retries with the next sequence number.
//
// Used by the Phase 0.6 prorated_admission catch-up create site; other
// create sites in this file (split-schedule, admission-anchored) do not
// have concurrent-claim risk and continue to use claimInvoiceNumber directly.
async function claimAndCreateInvoice(base44, llcId, llcCode, year, invoicePayload) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const invoiceNumber = await claimInvoiceNumber(base44, llcId, llcCode, year);
    const invoice = await base44.asServiceRole.entities.AccountingInvoice.create({
      ...invoicePayload,
      number: invoiceNumber,
    });

    // Post-claim verification: re-query and detect collision
    const sameNumber = await base44.asServiceRole.entities.AccountingInvoice.filter({
      llc_id: llcId,
      number: invoiceNumber,
      status: { $nin: ['void'] },
    });

    if (sameNumber.length <= 1) {
      return { invoice, invoiceNumber };
    }

    // Collision: sort by created_date ascending; the earliest writer keeps
    // the number. We void our record if we're not the earliest.
    const sorted = [...sameNumber].sort((a, b) =>
      new Date(a.created_date || 0).getTime() - new Date(b.created_date || 0).getTime()
    );
    const earliest = sorted[0];
    if (earliest.id === invoice.id) {
      // We are the earliest — keep the record.
      console.warn(`[triggerCatchUpOnProfileCreate] Collision detected on ${invoiceNumber} but we are the earliest (id=${invoice.id}); keeping.`);
      return { invoice, invoiceNumber };
    }

    // We are NOT the earliest — void our record and retry with the next number.
    console.warn(`[triggerCatchUpOnProfileCreate] Collision on ${invoiceNumber} (we lost, earliest=${earliest.id}); voiding our record (id=${invoice.id}) and retrying.`);
    try {
      await base44.asServiceRole.entities.AccountingInvoice.update(invoice.id, {
        status: 'void',
        notes: 'Voided: invoice number collision (concurrent claim by another writer)',
      });
    } catch (voidErr) {
      console.warn(`[triggerCatchUpOnProfileCreate] Failed to void colliding invoice ${invoice.id}: ${voidErr.message}`);
    }
    // Loop: try claim again with the next sequence.
  }
  throw new Error('claimAndCreateInvoice: retry loop exhausted after 5 collisions');
}

// ── Supabase service-role entity shim ────────────────────────────────────────
// Reproduces the slice of src/api/supabaseEntities.js this function needs, so
// the ported handler body keeps calling `base44.asServiceRole.entities.X.{list,
// filter,create,update}` and `base44.asServiceRole.functions.invoke` unchanged.
// All tables used here snake_case cleanly (BillingProfile→billing_profile,
// AccountingInvoice→accounting_invoice, InvoiceLineItem→invoice_line_item,
// PayerAlias→payer_alias, AccountingCustomer→accounting_customer,
// Resident→resident, Facility→facility, LLC→llc, BillingAuditLog→
// billing_audit_log, SystemAlert→system_alert), so no ENTITY_ALIASES pin is
// needed. created_date is exposed from created_at on read (Base44 parity —
// claimAndCreateInvoice's collision sort reads inv.created_date).
const FIELD_ALIASES = { created_date: 'created_at', updated_date: 'updated_at' };
function aliasField(field) { return FIELD_ALIASES[field] || field; }
function snakeCase(name) { return name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase(); }

function applyFilters(builder, query) {
  let q = builder;
  for (const [rawKey, value] of Object.entries(query || {})) {
    if (value === undefined) continue;
    const col = aliasField(rawKey);
    if (value === null) { q = q.is(col, null); continue; }
    if (typeof value === 'object' && !Array.isArray(value)) {
      for (const [op, operand] of Object.entries(value)) {
        switch (op) {
          case '$in':  q = q.in(col, operand); break;
          case '$nin': q = q.not(col, 'in', `(${operand.join(',')})`); break;
          case '$gt':  q = q.gt(col, operand); break;
          case '$gte': q = q.gte(col, operand); break;
          case '$lt':  q = q.lt(col, operand); break;
          case '$lte': q = q.lte(col, operand); break;
          case '$ne':  q = q.neq(col, operand); break;
          case '$exists': q = operand ? q.not(col, 'is', null) : q.is(col, null); break;
          default: throw new Error(`[Supabase adapter] Unsupported filter operator '${op}' on field '${rawKey}'`);
        }
      }
      continue;
    }
    q = q.eq(col, value);
  }
  return q;
}
function applySort(builder, sort) {
  if (!sort || typeof sort !== 'string') return builder;
  const descending = sort.startsWith('-');
  const field = aliasField(descending ? sort.slice(1) : sort);
  return builder.order(field, { ascending: !descending });
}
function applyLimit(builder, limit) {
  return typeof limit === 'number' ? builder.limit(limit) : builder;
}
// Base44 parity: expose created_date (← created_at) and updated_date on read.
function mapRead(row) {
  if (!row || typeof row !== 'object') return row;
  return {
    ...row,
    created_date: row.created_at ?? row.created_date ?? null,
    updated_date: row.updated_at ?? row.updated_date ?? null,
  };
}
// Strip read-only timestamp aliases from write payloads (never real columns).
function mapWrite(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  if ('created_date' in data || 'updated_date' in data) {
    const out = { ...data };
    delete out.created_date;
    delete out.updated_date;
    return out;
  }
  return data;
}
function makeEntities(supabase) {
  return new Proxy({}, {
    get(_t, name) {
      if (typeof name !== 'string') return undefined;
      const table = snakeCase(name);
      return {
        async list(sort, limit) {
          let q = supabase.from(table).select('*');
          q = applySort(q, sort);
          q = applyLimit(q, limit);
          const { data, error } = await q;
          if (error) throw error;
          return (data || []).map(mapRead);
        },
        async filter(query, sort, limit) {
          let q = supabase.from(table).select('*');
          q = applyFilters(q, query);
          q = applySort(q, sort);
          q = applyLimit(q, limit);
          const { data, error } = await q;
          if (error) throw error;
          return (data || []).map(mapRead);
        },
        async create(data) {
          const { data: created, error } = await supabase.from(table).insert(mapWrite(data)).select().single();
          if (error) throw error;
          return mapRead(created);
        },
        async update(id, data) {
          const { data: updated, error } = await supabase.from(table).update(mapWrite(data)).eq('id', id).select().single();
          if (error) throw error;
          return mapRead(updated);
        },
      };
    },
  });
}

// CORS headers for EVERY response, not only the preflight. Before 2026-12-23
// only the OPTIONS answer carried them, so the browser ran the function (the
// invoices were created) but refused to read the POST answer, and
// supabase.functions.invoke threw "Failed to send a request to the Edge
// Function". The Activation wizard then showed "Catch-up billing did not run"
// on every activation even when the catch-up invoice had been created.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function withCors(res) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

Deno.serve(async (req) => withCors(await handleRequest(req)));

async function handleRequest(req) {
  // CORS preflight (browser invokes via supabase.functions.invoke)
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  try {
    // ── PORT: build the base44.asServiceRole-shaped shim over a service-role client ──
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL'),
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    );
    const entities = makeEntities(supabase);
    const base44 = {
      asServiceRole: {
        entities,
        functions: {
          invoke: async (name, payload) => {
            const { data, error } = await supabase.functions.invoke(name, { body: payload });
            if (error) throw error;
            return data;
          },
        },
      },
    };

    // ── PORT: direct-invocation envelope { profile_id } (was entity-hook event) ──
    const body = await req.json();
    const profileId = body?.profile_id;

    if (!profileId) {
      return Response.json({ skipped: true, reason: 'No profile_id in request payload' });
    }

    // Load the profile from the DB. The direct-invocation envelope carries only
    // the id (the Base44 entity-hook used to deliver the full row in body.data).
    const profileRows = await base44.asServiceRole.entities.BillingProfile.filter({ id: profileId });
    const profile = profileRows?.[0];
    if (!profile) {
      return Response.json({ skipped: true, reason: 'Profile not found' });
    }

    // ── EXISTING-RESIDENT IMPORT BOUNDARY ──────────────────────────────────
    // For imports the user has explicitly chosen a billing_start_date that is
    // later than the historical move-in. The wizard promises in writing that
    // "no invoices will be generated for service prior to [Billing Start Date]."
    // Honor that promise by skipping ALL catch-up generation for imports —
    // including LOA delegation, split-schedule catch-up, prepaid advance, and
    // standard prorated catch-up. recurringBillingRun will pick up the first
    // legitimate cycle when next_invoice_date arrives.
    if (profile?.activation_mode === 'existing_resident_import') {
      try {
        await base44.asServiceRole.entities.BillingAuditLog.create({
          resident_id: profile?.resident_id,
          entity_type: 'BillingProfile',
          entity_id: profileId,
          action: 'created',
          performed_by: backendActorLabel(null, 'triggerCatchUpOnProfileCreate'),
          performed_at: new Date().toISOString(),
          notes: 'triggerCatchUpOnProfileCreate skipped: existing_resident_import. No catch-up invoices generated. First invoice will fire from recurringBillingRun on next_invoice_date.',
          field_changes: JSON.stringify({
            profile_id: profileId,
            resident_id: profile?.resident_id,
            activation_mode: profile?.activation_mode,
            start_date: profile?.start_date,
            next_invoice_date: profile?.next_invoice_date,
          }),
        });
      } catch (auditErr) {
        console.warn(`[triggerCatchUpOnProfileCreate] BillingAuditLog write failed (non-fatal): ${auditErr.message}`);
      }
      return Response.json({
        skipped: true,
        reason: 'existing_resident_import — no catch-up invoices generated',
        profile_id: profileId,
      });
    }

    // Skip: rate = 0 (Charity/Subsidy)
    if (!profile?.rate_amount || profile.rate_amount === 0) {
      return Response.json({ skipped: true, reason: 'rate_amount = 0 — Charity/Subsidy, no invoice generated' });
    }

    // EARLY EXIT: LOA payers (admission_date_anchored + max_invoices, e.g. Kaiser/Sutter).
    // Normally handled by the activation wizard. But if invoices_generated = 0 and no invoices
    // exist yet (missed activation), delegate to the appropriate LOA generator as a catch-up.
    if (profile?.payer_alias_id) {
      const quickAliasCheck = await base44.asServiceRole.entities.PayerAlias.filter({ id: profile.payer_alias_id });
      const quickAlias = quickAliasCheck?.[0];
      if (quickAlias?.invoice_schedule === 'admission_date_anchored' && quickAlias?.max_invoices) {
        // Check if Invoice 1 was already generated
        const existingLOA = await base44.asServiceRole.entities.AccountingInvoice.filter({
          billing_profile_id: profileId,
          status: { $nin: ['void'] },
        });
        if (existingLOA.length > 0 || (profile.invoices_generated ?? 0) > 0) {
          console.log(`[triggerCatchUpOnProfileCreate] SKIP: LOA payer (${quickAlias.alias}) — Invoice 1 already generated`);
          return Response.json({ skipped: true, reason: `LOA payer (${quickAlias.alias}) — Invoice 1 already generated` });
        }
        // No invoice yet — delegate to the LOA generator as catch-up for Invoice 1
        const loaFunctionName = quickAlias.canonical === 'sutter' ? 'generateSutterLOAInvoice' : 'generateKaiserLOAInvoice';
        console.log(`[triggerCatchUpOnProfileCreate] Delegating LOA Invoice 1 to ${loaFunctionName} for ${quickAlias.alias} (catch-up — no invoice found)`);
        const result = await base44.asServiceRole.functions.invoke(loaFunctionName, {
          billing_profile_id: profileId,
          invoice_number: 1,
        });
        return Response.json({ delegated: true, loa_function: loaFunctionName, result });
      }
    }

    // Basic eligibility
    if (!profile?.recurring_enabled) {
      console.log(`[triggerCatchUpOnProfileCreate] Skipping invoice generation for profile ${profileId} — recurring_enabled=false. Stamping billing_setup_complete and billing_entity_id.`);
      // Still stamp completion fields — the wizard depends on this even when
      // no invoices are generated. Without this, secondary profiles created
      // with recurring_enabled=false are left in a stalled incomplete state.
      try {
        // Resolve billing_entity_id from the resident's facility
        const residentRows = await base44.asServiceRole.entities.Resident.filter({ id: profile.resident_id });
        const residentForStamp = residentRows?.[0];
        const facilityRows = residentForStamp?.assigned_facility_id
          ? await base44.asServiceRole.entities.Facility.filter({ id: residentForStamp.assigned_facility_id })
          : [];
        const facilityForStamp = facilityRows?.[0];
        const stampData = { billing_setup_complete: true, go_live_date: new Date().toISOString() };
        if (facilityForStamp?.billing_entity_id) {
          stampData.billing_entity_id = facilityForStamp.billing_entity_id;
        }
        await base44.asServiceRole.entities.BillingProfile.update(profileId, stampData);
        console.log(`[triggerCatchUpOnProfileCreate] Stamped completion for recurring_enabled=false profile ${profileId}`);
      } catch (stampErr) {
        console.warn(`[triggerCatchUpOnProfileCreate] Failed to stamp completion for profile ${profileId}: ${stampErr.message}`);
      }
      return Response.json({ skipped: true, reason: 'recurring_enabled=false', completion_stamped: true });
    }
    if (profile?.status !== 'active') {
      return Response.json({ skipped: true, reason: `status=${profile?.status}` });
    }
    if (profile?.billing_active === false) {
      return Response.json({ skipped: true, reason: 'billing_active=false (imported, not yet live)' });
    }
    if (!profile?.start_date) {
      return Response.json({ skipped: true, reason: 'Missing start_date' });
    }

    // PT-locked: always use Pacific Time for "today" — never raw UTC
    const todayStr = todayPT();
    const today = parseLocalDate(todayStr);
    const catchUpStart = parseLocalDate(profile.start_date);

    if (catchUpStart > today) {
      return Response.json({ skipped: true, reason: 'start_date is in the future — no catch-up needed' });
    }

    // Load payer alias
    const allAliases = await base44.asServiceRole.entities.PayerAlias.list();
    const alias = allAliases.find(a => a.id === profile.payer_alias_id)
      || allAliases.find(a => a.alias?.toLowerCase() === profile.payer_name?.toLowerCase());

    if (!alias) {
      return Response.json({ skipped: true, reason: `No payer alias for "${profile.payer_name}"` });
    }

    // Re-fetch the profile to confirm it still exists before proceeding
    const freshProfiles = await base44.asServiceRole.entities.BillingProfile.filter({ id: profileId });
    const freshProfile = freshProfiles?.[0];
    if (!freshProfile) {
      return Response.json({ skipped: true, reason: 'Profile not found on re-fetch' });
    }

    // Idempotency: fetch all non-void invoices for this profile
    const existingInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
      billing_profile_id: profileId,
      status: { $nin: ['void'] },
    });
    // For non-split-schedule payers: any existing invoice means fully done
    // For 15th_and_last: 3-case smart check inside the branch below (enables Invoice 2 self-heal)
    if (alias.invoice_schedule !== '15th_and_last' && existingInvoices.length > 0) {
      return Response.json({ skipped: true, reason: `Invoices already exist (${existingInvoices.length})` });
    }

    // CORRECTION 5: Private Pay Resident's Portion — require primary profile
    const isResidentsPortion = alias.canonical === 'private_pay_residents_portion'
      || profile.payer_name?.toLowerCase().includes("resident's portion")
      || profile.payer_name?.toLowerCase().includes("residents portion");

    if (isResidentsPortion) {
      const allProfiles = await base44.asServiceRole.entities.BillingProfile.filter({ resident_id: profile.resident_id });
      const primaryPayers = ['mastercare_long_term', 'alta', 'calaim', 'ils'];
      const hasPrimary = allProfiles.some(p =>
        p.id !== profileId && p.status === 'active' &&
        primaryPayers.some(pp => p.payer_name?.toLowerCase().includes(pp.replace('_', ' ')) || (p.payer_alias_id && p.payer_alias_id !== profile.payer_alias_id))
      );

      if (!hasPrimary) {
        const residents = await base44.asServiceRole.entities.Resident.filter({ id: profile.resident_id });
        const resident = residents?.[0];
        const residentName = resident ? `${resident.first_name} ${resident.last_name}` : profile.resident_id;

        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'billing_setup',
          alert_type: 'secondary_profile_without_primary',
          severity: 'warning',
          resident_id: profile.resident_id,
          triggered_at: new Date().toISOString(),
          triggered_by_action: 'triggerCatchUpOnProfileCreate',
          title: `Secondary profile without primary — ${residentName}`,
          description: `Private Pay Resident's Portion profile exists but no primary payer profile found. Review billing setup before invoicing.`,
          context_key: profileId,
          notify_roles: ['accounting_manager'],
        });

        return Response.json({ skipped: true, reason: 'No primary profile — SystemAlert created', alert_created: true });
      }
    }

    // Load support data
    const customers = await base44.asServiceRole.entities.AccountingCustomer.list();
    const customer = customers.find(c => c.canonical_key === alias.canonical)
      || customers.find(c => c.name?.toLowerCase() === alias.alias?.toLowerCase());
    if (!customer) {
      return Response.json({ skipped: true, reason: `No AccountingCustomer for "${alias.alias}"` });
    }

    const residents = await base44.asServiceRole.entities.Resident.filter({ id: profile.resident_id });
    const resident = residents?.[0];
    if (!resident) {
      return Response.json({ skipped: true, reason: 'Resident not found' });
    }

    const allFacilities = await base44.asServiceRole.entities.Facility.list();
    const facilityMap = Object.fromEntries(allFacilities.map(f => [f.id, f]));
    const facility_id = resident.assigned_facility_id || null;
    if (!facility_id) {
      return Response.json({ skipped: true, reason: 'Cannot resolve facility' });
    }

    const llcs = await base44.asServiceRole.entities.LLC.filter({ llc_id: facilityMap[facility_id]?.llc_id });
    const llc = llcs?.[0];
    if (!llc) {
      return Response.json({ skipped: true, reason: 'Cannot resolve LLC' });
    }

    const llcCode = (llc?.llc_id || llc?.name || '').toString().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);

    // Portal payer routing
    const isPortalPayer = PORTAL_PAYER_CANONICALS.has(alias.canonical) || alias.requires_manual_portal_upload || alias.manual_only;
    const deliveryEmail = isPortalPayer ? null : (profile.billing_contact_email || profile.payer_email || alias.invoice_email || null);
    // Routing: portal payers → portal_required; no-email private pay → manual_delivery_required; email present → queued.
    const deliveryStatus = isPortalPayer
      ? 'portal_required'
      : (deliveryEmail ? 'queued' : 'manual_delivery_required');
    const scheduledSendAt = (!isPortalPayer && deliveryEmail) ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
    const portalNote = isPortalPayer ? `Portal submission required — ${alias.alias}. ` : '';

    const invoicesCreated = [];

    // ─── SPLIT SCHEDULE (MC Recuperative: 15th_and_last) ───
    // Gating principle: never bill a period that hasn't ended. For each scheduled
    // billing date that has already passed since move-in, generate the missing
    // invoice on activation. For any scheduled billing date still in the future,
    // leave the invoice to recurringBillingRun on its natural date — same-day
    // (todayStr === runDate) defers to the recurring run, idempotency on
    // billing_profile_id + period prevents doubles. NID is set to the next still-
    // pending billing date so the recurring run picks the profile up correctly.
    //
    // Dependency: recurringBillingRun must invoice usage_based profiles whose
    // start_date falls inside the billing period. The L720 guard there is now
    // calendar_based-only; deriveUsageBasedSegments clips to the assignment chain.
    if (alias.invoice_schedule === '15th_and_last') {
      const { periodEnd, nextInvoiceDate, secondPeriodStart, secondPeriodEnd } = getSplitSchedulePeriod(catchUpStart);
      const catchUpEndDate = parseLocalDate(periodEnd);

      if (catchUpStart > catchUpEndDate) {
        return Response.json({ skipped: true, reason: `Split schedule period invalid: ${profile.start_date} → ${periodEnd}` });
      }

      // Short-circuit: any prior admission catch-up invoice for this profile means split-schedule
      // generation was already run. Without this guard, re-firing the automation (e.g. profile
      // edits, retries) can produce duplicate UNEXPECTED_PERIOD invoices when period boundaries
      // shift between firings and the period-match idempotency below fails to detect the prior
      // invoice. Detects both invoice_type='prorated_admission' (post-fix) and legacy notes-prefix
      // entries (`Prorated admission invoice — ...`). Voided invoices are ignored by the helper.
      if (hasPriorAdmissionCatchUp(existingInvoices)) {
        console.log(`[triggerCatchUpOnProfileCreate] SKIP split-schedule: prior admission catch-up invoice already exists for profile ${profileId}`);
        return Response.json({
          skipped: true,
          reason: 'Prior admission catch-up invoice exists — split-schedule generation skipped',
        });
      }

      // Run dates: the days on which a fully-present resident would have been billed.
      // Day 1–15 move-in: Invoice 1 fires on the 15th, Invoice 2 fires on last day.
      // Day 16–end move-in: the single invoice fires on last day; no Invoice 2 exists.
      const moveInYear  = catchUpStart.getFullYear();
      const moveInMonth = catchUpStart.getMonth() + 1;
      const moveInDay   = catchUpStart.getDate();
      const lastDayNum  = getLastDayOfMonth(moveInYear, moveInMonth);
      const lastDayStr  = toLocalDateStr(new Date(moveInYear, moveInMonth - 1, lastDayNum));
      const fifteenthStr = toLocalDateStr(new Date(moveInYear, moveInMonth - 1, 15));
      const inv1RunDateStr = moveInDay <= 15 ? fifteenthStr : lastDayStr;
      const inv2RunDateStr = moveInDay <= 15 ? lastDayStr : null;

      // Smart idempotency: 3-case check enables self-healing when Invoice 2 was missing
      const inv1Exists = existingInvoices.some(inv =>
        inv.period_start === profile.start_date && inv.period_end === periodEnd
      );
      const inv2Exists = secondPeriodStart
        ? existingInvoices.some(inv => inv.period_start === secondPeriodStart && inv.period_end === secondPeriodEnd)
        : true; // day 16–end admissions have no Invoice 2 — treat as satisfied
      if (inv1Exists && inv2Exists) {
        return Response.json({ skipped: true, reason: 'Both split-schedule invoices already exist — fully done' });
      }

      // Catch-up gates: only fire an invoice on activation if its run date already passed.
      const inv1ShouldCreate = !inv1Exists && todayStr > inv1RunDateStr;
      const inv2ShouldCreate = !!secondPeriodStart && !inv2Exists && todayStr > inv2RunDateStr;

      const daysInMonth = getLastDayOfMonth(catchUpStart.getFullYear(), catchUpStart.getMonth() + 1);
      const dailyRate = profile.rate_type === 'daily' ? profile.rate_amount : (profile.rate_amount / daysInMonth);

      if (inv1ShouldCreate) {
        const totalDays = daysBetweenInclusive(catchUpStart, catchUpEndDate);
        const amount = Math.round(dailyRate * totalDays * 100) / 100;
        const dueDate = calcDueDate(todayStr, alias.payment_terms_days || profile.pay_terms || 'net_45');

        // Fix B: pass the LLC code string (not the Base44 entity id) so the
        // internal AccountingInvoice.filter({ llc_id }) finds existing invoices
        // and maxSeq is computed correctly.
        const invoiceNumber = await claimInvoiceNumber(base44, facilityMap[facility_id]?.llc_id, llcCode, catchUpStart.getFullYear());
        const invoice = await base44.asServiceRole.entities.AccountingInvoice.create({
          llc_id: llc.llc_id, facility_id, customer_id: customer.id,
          resident_id: profile.resident_id, billing_profile_id: profileId,
          payer_alias_id: alias.id, number: invoiceNumber,
          date: todayStr, due_date: dueDate,
          period_start: profile.start_date, period_end: periodEnd,
          subtotal: amount, tax: 0, total: amount, balance: amount, amount_paid: 0,
          status: 'open', invoice_type: 'prorated_admission',
          delivery_email: deliveryEmail, delivery_status: deliveryStatus,
          scheduled_send_at: scheduledSendAt,
          notes: `${portalNote}Prorated admission invoice — ${alias.alias} | ${profile.start_date} to ${periodEnd} | ${totalDays}d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
          last_edited_at: new Date().toISOString(),
        });

        await base44.asServiceRole.entities.InvoiceLineItem.create({
          invoice_id: invoice.id,
          description: `${portalNote}Prorated admission: ${profile.start_date}–${periodEnd} | ${totalDays}d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
          quantity: totalDays, unit_price: dailyRate, amount,
          period_start: profile.start_date, period_end: periodEnd,
        });

        invoicesCreated.push({ id: invoice.id, number: invoiceNumber, period: `${profile.start_date} → ${periodEnd}`, amount });
        console.log(`[triggerCatchUpOnProfileCreate] ✓ Split schedule (${alias.alias}): ${invoiceNumber} | ${totalDays}d | $${amount}`);
      } else if (inv1Exists) {
        console.log(`[triggerCatchUpOnProfileCreate] Invoice 1 already exists for ${profile.start_date}–${periodEnd} — self-heal mode, proceeding to Invoice 2`);
      } else {
        console.log(`[triggerCatchUpOnProfileCreate] Invoice 1 deferred — run date ${inv1RunDateStr} not yet passed (today=${todayStr}); recurring run will generate it`);
      }

      // Invoice 2: second half of admission month (16th → last day).
      // Only present when move-in is days 1–15 (secondPeriodStart returned by getSplitSchedulePeriod).
      // Gate on its own run date (last day of move-in month) — defer to recurring run if not yet passed.
      if (inv2ShouldCreate) {
          const inv2Start  = parseLocalDate(secondPeriodStart);
          const inv2End    = parseLocalDate(secondPeriodEnd);
          const inv2Days   = daysBetweenInclusive(inv2Start, inv2End);
          const inv2Amount = Math.round(dailyRate * inv2Days * 100) / 100;
          // Fix B: pass the LLC code (not entity id) for correct maxSeq.
          const inv2Number = await claimInvoiceNumber(base44, facilityMap[facility_id]?.llc_id, llcCode, catchUpStart.getFullYear());
          const inv2DueDate = calcDueDate(todayStr, alias.payment_terms_days || profile.pay_terms || 'net_45');
          const inv2Invoice = await base44.asServiceRole.entities.AccountingInvoice.create({
            llc_id: llc.llc_id, facility_id, customer_id: customer.id,
            resident_id: profile.resident_id, billing_profile_id: profileId,
            payer_alias_id: alias.id, number: inv2Number,
            date: todayStr, due_date: inv2DueDate,
            period_start: secondPeriodStart, period_end: secondPeriodEnd,
            subtotal: inv2Amount, tax: 0, total: inv2Amount, balance: inv2Amount, amount_paid: 0,
            status: 'open', invoice_type: 'prorated_admission',
            delivery_email: deliveryEmail, delivery_status: deliveryStatus,
            scheduled_send_at: scheduledSendAt,
            notes: `${portalNote}Second-half admission invoice — ${alias.alias} | ${secondPeriodStart} to ${secondPeriodEnd} | ${inv2Days}d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
            last_edited_at: new Date().toISOString(),
          });
          await base44.asServiceRole.entities.InvoiceLineItem.create({
            invoice_id: inv2Invoice.id,
            description: `${portalNote}Second-half admission: ${secondPeriodStart}–${secondPeriodEnd} | ${inv2Days}d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
            quantity: inv2Days, unit_price: dailyRate, amount: inv2Amount,
            period_start: secondPeriodStart, period_end: secondPeriodEnd,
          });
          invoicesCreated.push({ id: inv2Invoice.id, number: inv2Number, period: `${secondPeriodStart} → ${secondPeriodEnd}`, amount: inv2Amount });
          console.log(`[triggerCatchUpOnProfileCreate] ✓ Split schedule Invoice 2 (${alias.alias}): ${inv2Number} | ${inv2Days}d | $${inv2Amount}`);
      } else if (secondPeriodStart && inv2Exists) {
        console.log(`[triggerCatchUpOnProfileCreate] Invoice 2 already exists for ${secondPeriodStart}–${secondPeriodEnd}, skipping`);
      } else if (secondPeriodStart) {
        console.log(`[triggerCatchUpOnProfileCreate] Invoice 2 deferred — run date ${inv2RunDateStr} not yet passed (today=${todayStr}); recurring run will generate it`);
      }

      // NID = the next still-pending billing date. Recurring run picks up the profile when NID <= runDate.
      const inv1Final = inv1Exists || inv1ShouldCreate;
      const inv2Final = !secondPeriodStart || inv2Exists || inv2ShouldCreate;
      const computedNextInvoiceDate = !inv1Final
        ? inv1RunDateStr
        : (!inv2Final ? inv2RunDateStr : nextInvoiceDate);
      await base44.asServiceRole.entities.BillingProfile.update(profileId, { next_invoice_date: computedNextInvoiceDate });
      console.log(`[triggerCatchUpOnProfileCreate] next_invoice_date → ${computedNextInvoiceDate} (${alias.alias})`);

    } else if (alias.invoice_schedule === 'admission_date_anchored' && !alias.max_invoices) {
      // ─── ADMISSION-ANCHORED RECURRING CATCH-UP (ASC, CalAIM) ───
      // Generate invoice for the CURRENT active cycle only (not all backdated cycles).
      // Cycle anchored to profile.start_date (ASC-assigned date, staff-entered — not move-in).
      // Period: start_date + N*30 → start_date + N*30 + 29. Current cycle = the one containing today or already past.
      const anchorDate = profile.start_date;
      const periodDays = alias.billing_period_days || 30;
      const anchorD = catchUpStart; // parseLocalDate(profile.start_date) — already computed above
      const today2 = new Date(today);

      // Find the current cycle: the latest cycle whose period_start <= today
      let cycleStart = null, cycleEnd = null;
      for (let n = 0; n < 1000; n++) {
        const cs = new Date(anchorD);
        cs.setDate(cs.getDate() + n * periodDays);
        const ce = new Date(cs);
        ce.setDate(ce.getDate() + periodDays - 1);
        if (cs <= today2) {
          cycleStart = cs;
          cycleEnd = ce;
        } else {
          break;
        }
      }

      if (!cycleStart) {
        return Response.json({ skipped: true, reason: `ASC/CalAIM: no active cycle yet for anchor=${anchorDate}` });
      }

      const periodStartStr = toLocalDateStr(cycleStart);
      const periodEndStr = toLocalDateStr(cycleEnd);

      // Idempotency: skip if already invoiced for this cycle
      const existingCycle = await base44.asServiceRole.entities.AccountingInvoice.filter({
        billing_profile_id: profileId,
        period_start: periodStartStr,
        period_end: periodEndStr,
        status: { $nin: ['void'] },
      });
      if (existingCycle.length > 0) {
        return Response.json({ skipped: true, reason: `ASC/CalAIM: already invoiced for cycle ${periodStartStr}–${periodEndStr}` });
      }

      const totalDays = periodDays;
      const amount = profile.rate_amount; // flat rate
      // Fix B: alias.payment_terms_days is source of truth; profile.pay_terms is fallback.
      const dueDate = calcDueDate(todayStr, alias?.payment_terms_days ?? profile.pay_terms ?? 30);

      // next_invoice_date = period_end of next cycle - 9 (generate 10 days before next cycle ends)
      const nextCycleEnd = new Date(cycleEnd);
      nextCycleEnd.setDate(nextCycleEnd.getDate() + periodDays);
      const nextGenDate = new Date(nextCycleEnd);
      nextGenDate.setDate(nextGenDate.getDate() - 9);
      const nextInvoiceDateStr = toLocalDateStr(nextGenDate);

      // Fix B: pass the LLC code (not entity id) for correct maxSeq.
      const invoiceNumber = await claimInvoiceNumber(base44, facilityMap[facility_id]?.llc_id, llcCode, cycleStart.getFullYear());
      const invoice = await base44.asServiceRole.entities.AccountingInvoice.create({
        llc_id: llc.llc_id, facility_id, customer_id: customer.id,
        resident_id: profile.resident_id, billing_profile_id: profileId,
        payer_alias_id: alias.id, number: invoiceNumber,
        date: todayStr, due_date: dueDate,
        period_start: periodStartStr, period_end: periodEndStr,
        subtotal: amount, tax: 0, total: amount, balance: amount, amount_paid: 0,
        status: 'open', invoice_type: 'standard',
        delivery_email: null, delivery_status: 'portal_required', scheduled_send_at: null,
        notes: `${portalNote}${alias.alias} — ${periodStartStr}–${periodEndStr} | Current admission-anchored cycle | Portal upload required`,
        last_edited_at: new Date().toISOString(),
      });

      await base44.asServiceRole.entities.InvoiceLineItem.create({
        invoice_id: invoice.id,
        description: `${alias.alias} | ${periodStartStr}–${periodEndStr} | 30-day admission-anchored cycle`,
        quantity: totalDays, unit_price: Math.round((amount / totalDays) * 100) / 100, amount,
        period_start: periodStartStr, period_end: periodEndStr,
      });

      // Bookkeeping alert
      if (alias.alert_bookkeeping_on_generation) {
        const resName = `${resident.first_name} ${resident.last_name}`;
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'billing_setup',
          alert_type: 'bookkeeping_review_required',
          severity: 'info',
          resident_id: profile.resident_id,
          facility_id,
          triggered_at: new Date().toISOString(),
          triggered_by_action: 'triggerCatchUpOnProfileCreate',
          title: `${alias.alias} Invoice Generated — Bookkeeping Review: ${resName}`,
          description: `Catch-up invoice ${invoiceNumber} for ${alias.alias} cycle ${periodStartStr}–${periodEndStr}. Upload to portal and post payment when received.`,
          action_url: `/residents/${profile.resident_id}?tab=billing`,
          context_key: `bookkeeping_${invoice.id}`,
          notify_roles: ['accounting_manager'],
        });
      }

      await base44.asServiceRole.entities.BillingProfile.update(profileId, { next_invoice_date: nextInvoiceDateStr });

      invoicesCreated.push({ id: invoice.id, number: invoiceNumber, period: `${periodStartStr} → ${periodEndStr}`, amount, next_invoice_date: nextInvoiceDateStr });
      console.log(`[triggerCatchUpOnProfileCreate] ✓ ASC/CalAIM catch-up (${alias.alias}): ${invoiceNumber} | ${periodStartStr}→${periodEndStr} | $${amount} | next → ${nextInvoiceDateStr}`);

    } else {
      // ─── STANDARD CATCH-UP (all other payers — calendar_based + prepaid) ───
      //
      // ARCHITECTURE (Phase 0.6): single source of truth.
      // - trigger (here), sweep, and recurringBillingRun's prorated stub all
      //   route through computeAdmissionCatchUp (inlined above; canonical at
      //   base44/_shared/computeAdmissionCatchUp.ts). They produce identical
      //   periods and amounts.
      // - The helper handles same-day, backdated, and future admissions:
      //   future → defers; same-day and backdated → produce a single
      //   catch-up invoice covering [start_date, next_period_start − 1],
      //   blended across month boundaries with full-precision math and a
      //   single round at the end.
      // - The "advance branch" that previously generated "Full month advance
      //   billing" was DELETED in Phase 0.6. For calendar_based + prepaid +
      //   move_in_proration_allowed=true (Private Pay), only the catch-up
      //   invoice is created here. The standard period invoice is generated
      //   by recurringBillingRun on the next anchor.
      //
      // Idempotency: outer check at the top of this function (lines ~240–242)
      // skips if ANY non-void invoice exists for this profile. The helper
      // additionally checks for a prior prorated_admission specifically.
      //
      // The split-schedule branch (15th_and_last, MC Recup/LT) and the
      // admission_date_anchored branch (Kaiser LOA) above are NOT affected
      // by this rewrite — they have their own catch-up semantics.
      const catchUp = computeAdmissionCatchUp({
        profile,
        alias,
        todayStr,
        existingInvoices,
      });

      if (!catchUp.hasCatchUp) {
        console.log(`[triggerCatchUpOnProfileCreate] No catch-up generated (${catchUp.reason}) — start=${profile.start_date} today=${todayStr} nid=${profile.next_invoice_date}`);
        return Response.json({
          skipped: true,
          reason: catchUp.reason,
          start_date: profile.start_date,
          next_invoice_date: profile.next_invoice_date,
        });
      }

      if (catchUp.warning) {
        console.warn(`[triggerCatchUpOnProfileCreate] ${catchUp.warning}`);
        try {
          await base44.asServiceRole.entities.BillingAuditLog.create({
            resident_id: profile.resident_id,
            entity_type: 'BillingProfile',
            entity_id: profileId,
            action: 'created',
            performed_by: backendActorLabel(null, 'triggerCatchUpOnProfileCreate'),
            performed_at: new Date().toISOString(),
            notes: `Phase 0.7 advisory: ${catchUp.warning}`,
            field_changes: JSON.stringify({ start_date: profile.start_date, today: todayStr, alias: alias.canonical }),
          });
        } catch { /* non-fatal */ }
      }

      // Fix B: alias.payment_terms_days is source of truth; profile.pay_terms is fallback.
      const dueDate = calcDueDate(todayStr, alias?.payment_terms_days ?? profile.pay_terms ?? 30);
      // Display daily rate uses the first segment's own amount/days. Segments
      // carry segAmount + days (see computeAdmissionCatchUp) but NOT monthlyRate,
      // so the old `segments[0].monthlyRate` read was always undefined and the
      // ternary always fell to 0 — storing unit_price=0 on every catch-up line.
      // segAmount/days == monthlyRate/daysInMonth, i.e. the true per-day rate.
      const seg0 = catchUp.segments[0];
      const displayDaily = seg0 && seg0.days
        ? Math.round((seg0.segAmount / seg0.days) * 100) / 100
        : 0;
      // Fix 4: claim+create with post-claim collision verification.
      // Fix B: pass the LLC code (not entity id) for correct maxSeq.
      const { invoice, invoiceNumber } = await claimAndCreateInvoice(
        base44, facilityMap[facility_id]?.llc_id, llcCode, parseLocalDate(catchUp.periodStart).getFullYear(),
        {
          llc_id: llc.llc_id, facility_id, customer_id: customer.id,
          resident_id: profile.resident_id, billing_profile_id: profileId,
          payer_alias_id: alias.id,
          date: todayStr, due_date: dueDate,
          period_start: catchUp.periodStart, period_end: catchUp.periodEnd,
          subtotal: catchUp.amount, tax: 0, total: catchUp.amount, balance: catchUp.amount, amount_paid: 0,
          status: 'open', invoice_type: catchUp.invoiceType, // 'prorated_admission' — used by sweep's idempotency check
          delivery_email: deliveryEmail, delivery_status: deliveryStatus,
          scheduled_send_at: scheduledSendAt,
          notes: `${portalNote}${catchUp.notes}${profile.rate_type === 'daily' ? ` @ ~$${displayDaily.toFixed(2)}/d` : ''}`,
          last_edited_at: new Date().toISOString(),
        }
      );

      await base44.asServiceRole.entities.InvoiceLineItem.create({
        invoice_id: invoice.id,
        description: `${portalNote}Prorated admission: ${catchUp.periodStart}–${catchUp.periodEnd} | ${catchUp.days}d`,
        quantity: catchUp.days, unit_price: displayDaily, amount: catchUp.amount,
        period_start: catchUp.periodStart, period_end: catchUp.periodEnd,
      });

      invoicesCreated.push({
        id: invoice.id, number: invoiceNumber,
        period: `${catchUp.periodStart} → ${catchUp.periodEnd}`,
        amount: catchUp.amount,
        days: catchUp.days,
        segments: catchUp.segments.length,
      });
      console.log(`[triggerCatchUpOnProfileCreate] ✓ Standard (${alias.alias}): ${invoiceNumber} | ${catchUp.days}d across ${catchUp.segments.length} seg(s) | $${catchUp.amount}`);

      // ─── FIX 1: advance profile.next_invoice_date past the catch-up window ───
      // The helper's advance loop converged on `catchUp.nextInvoiceDate`. That is
      // the anchor on which the recurring run should fire next to produce the
      // first non-overlapping standard period invoice. Without this write, the
      // recurring run's candidate filter (nid <= today) keeps including this
      // profile on every run for as long as the stale nid remains in the past,
      // and produces phantom standard-period invoices that overlap the catch-up.
      if (catchUp.nextInvoiceDate && catchUp.nextInvoiceDate !== profile.next_invoice_date) {
        const beforeNid = profile.next_invoice_date;
        try {
          await base44.asServiceRole.entities.BillingProfile.update(profileId, {
            next_invoice_date: catchUp.nextInvoiceDate,
          });
          console.log(`[triggerCatchUpOnProfileCreate] FIX1: advanced next_invoice_date ${beforeNid} → ${catchUp.nextInvoiceDate}`);
          try {
            await base44.asServiceRole.entities.BillingAuditLog.create({
              resident_id: profile.resident_id,
              entity_type: 'BillingProfile',
              entity_id: profileId,
              action: 'edited',
              performed_by: backendActorLabel(null, 'triggerCatchUpOnProfileCreate'),
              performed_at: new Date().toISOString(),
              notes: `Trigger advanced next_invoice_date past catch-up coverage to ${catchUp.nextInvoiceDate}`,
              field_changes: JSON.stringify({
                next_invoice_date: { from: beforeNid, to: catchUp.nextInvoiceDate },
                catch_up_period: `${catchUp.periodStart} → ${catchUp.periodEnd}`,
                catch_up_invoice_number: invoiceNumber,
              }),
            });
          } catch (auditErr) {
            console.warn(`[triggerCatchUpOnProfileCreate] could not write BillingAuditLog for nid advance: ${auditErr.message}`);
          }
        } catch (updateErr) {
          console.warn(`[triggerCatchUpOnProfileCreate] failed to advance next_invoice_date for profile ${profileId}: ${updateErr.message}`);
        }
      }

      // Private Pay: no email on file → SystemAlert for manual collection
      if (isPrivatePayAlias(alias) && !deliveryEmail) {
        const resName = `${resident.first_name} ${resident.last_name}`;
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'billing',
          alert_type: 'invoice_no_email',
          severity: 'warning',
          resident_id: profile.resident_id,
          facility_id,
          triggered_at: new Date().toISOString(),
          triggered_by_action: 'triggerCatchUpOnProfileCreate',
          title: `${resName} — Invoice requires manual collection (${alias.alias})`,
          description: `No email address on file for this billing profile. Invoice ${invoiceNumber} for ${catchUp.periodStart} to ${catchUp.periodEnd} cannot be sent automatically. Manual collection required — call, pickup, or arrange payment with resident/responsible party.`,
          action_url: `/residents/${profile.resident_id}?tab=billing`,
          context_key: `invoice_no_email_${invoice.id}`,
          notify_roles: ['accounting_manager'],
        });
        console.log(`[triggerCatchUpOnProfileCreate] ⚠ Private Pay no-email alert created for invoice ${invoiceNumber}`);
      }
    }

    // Stamp go_live_date only after all invoices successfully created
    await base44.asServiceRole.entities.BillingProfile.update(profileId, { go_live_date: new Date().toISOString() });
    return Response.json({ success: true, invoices: invoicesCreated });

  } catch (error) {
    console.error('[triggerCatchUpOnProfileCreate] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
}
