// ── Discharge → billing_audit_log ──────────────────────────────────────────
//
// UPDATE 2026-12-31: a discharge no longer calls logDischargeAudit from the screen. The one Discharge pop-up goes
// through discharge_resident_with_rules() (migration 20270103181700), which writes the same billing_audit_log rows
// inside the database, so an overseer's discharge and the office's leave the same record. logDischargeReversalAudit
// (used by the reactivation dialog) is still live; the discharge helpers below are kept for that history.
//
// WHY THIS EXISTS
// Two audit tables run side by side. `audit_log` is trigger-fed and catches
// every table write with real user identity. `billing_audit_log` is the one the
// resident's Billing Audit Trail card renders, and NOTHING writes it except
// explicit application code.
//
// The discharge flow wrote nothing to it. A discharge ends every active billing
// profile and mints the final invoices — the single most financially
// consequential action in the system — and the billing trail was silent about
// it (58 discharges in audit_log, zero in billing_audit_log). When L.Y.
// was discharged in error on 08/24/2026 the trail showed nothing at all at the
// moment of discharge; the nearest entry was an unrelated invoice edit 34
// minutes earlier.
//
// WHAT IT WRITES — three row shapes per discharge, matching the columns every
// existing writer uses (resident_id, entity_type, entity_id, action,
// performed_by, performed_at, notes, field_changes):
//
//   1. Resident        / 'discharged'         — date, type, reason
//   2. BillingProfile  / 'edited'             — ONE ROW PER PROFILE deactivated
//   3. Invoice         / 'created'            — each final invoice generated
//
// and one row when a discharge is reversed (the Reactivate Resident wizard):
//
//   4. Resident        / 'discharge_reversed' — so an undo is as visible as the
//                                               discharge it undoes
//
// BEST-EFFORT, ALWAYS. Every write here runs AFTER the discharge RPC has
// already committed, and every one is individually wrapped. A logging failure
// can never fail, block or roll back a discharge — the worst case is a missing
// audit row, which is exactly where we were before this module existed.
//
// This module adds NO behavior: it reads the RPC's own return value and the
// pre-discharge profile snapshot, and writes audit rows. It changes no
// discharge, billing or invoice-generation logic.

import { base44 } from "@/api/base44Client";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";

/** "$1,234.56" — "—" for anything non-numeric. */
function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** Trim to a single line and cap length so a pasted essay can't bloat a note. */
function oneLine(text, max = 300) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Actor label for the audit row. Call sites pass the enriched `actualUser` from
 * AuthContext; when that is missing we fall back to resolveCurrentActor so a
 * row is never attributed to "Unknown" just because a prop was absent.
 */
async function resolveActorLabel(performedBy) {
  const given = typeof performedBy === "string" ? performedBy.trim() : "";
  if (given) return given;
  try {
    return displayActor(await resolveCurrentActor(base44));
  } catch {
    return undefined; // logBillingAudit warns + records "Unknown"
  }
}

/**
 * Snapshot of the billing profiles a discharge is ABOUT to deactivate.
 *
 * Must be called BEFORE the discharge RPC: the RPC returns only a count
 * (`profiles_deactivated`), and once it has run every one of these profiles
 * reads back as inactive, so the payer name and prior end_date are the only
 * way to say WHICH profiles were closed and what changed.
 *
 * Never throws — returns [] on any failure, which simply means the per-profile
 * audit rows are skipped.
 */
export async function fetchProfilesForDischargeAudit(residentId) {
  if (!residentId) return [];
  try {
    const rows = await base44.entities.BillingProfile.filter({
      resident_id: residentId,
      status: "active",
    });
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    console.warn("[dischargeAudit] Pre-discharge profile snapshot failed (non-fatal):", err?.message);
    return [];
  }
}

/** Best-effort invoice-id lookup by invoice number (the RPC returns no id). */
async function findInvoiceIdByNumber(number) {
  if (!number) return undefined;
  try {
    const rows = await base44.entities.AccountingInvoice.filter({ number });
    return Array.isArray(rows) && rows[0]?.id ? rows[0].id : undefined;
  } catch {
    return undefined;
  }
}

/** One audit write, isolated: a throw here never escapes to the caller. */
async function safeLog(row, label) {
  try {
    await logBillingAudit(row);
  } catch (err) {
    console.warn(`[dischargeAudit] ${label} audit row failed (non-fatal):`, err?.message);
  }
}

/**
 * Write the billing-audit rows for a completed discharge.
 *
 * @param {object}   args
 * @param {string}   args.residentId
 * @param {string}   args.dischargeDate    'YYYY-MM-DD' as sent to the RPC
 * @param {string}   args.dischargeType    discharge taxonomy value
 * @param {string?}  args.reason           free-text discharge reason
 * @param {string?}  args.previousStatus   resident.status before the discharge
 * @param {object}   args.result           the discharge_resident RPC return value
 * @param {Array}    args.profilesBefore   fetchProfilesForDischargeAudit() output
 * @param {string?}  args.performedBy      displayActor(actualUser)
 */
export async function logDischargeAudit({
  residentId,
  dischargeDate,
  dischargeType,
  reason,
  previousStatus,
  result,
  profilesBefore = [],
  performedBy,
} = {}) {
  try {
    if (!residentId) return;
    const actor = await resolveActorLabel(performedBy);
    const invoices = Array.isArray(result?.invoices) ? result.invoices : [];
    const skipped = Array.isArray(result?.skipped) ? result.skipped : [];
    const newStatus = result?.status_set || null;
    // The 5-arg RPC reports `profiles_deactivated`; the atomic variant reports
    // `profiles_disarmed`. Prefer whichever came back, else the snapshot count.
    const profileCount =
      result?.profiles_deactivated ?? result?.profiles_disarmed ?? profilesBefore.length;
    const createdInvoices = invoices.filter((i) => i?.result?.created);

    // ── 1. Resident ────────────────────────────────────────────────────────
    const residentBits = [
      `Resident discharged ${dischargeDate || "—"}`,
      `type: ${dischargeType || "—"}`,
    ];
    if (reason) residentBits.push(`reason: ${oneLine(reason)}`);
    if (previousStatus && newStatus) residentBits.push(`status ${previousStatus} → ${newStatus}`);
    residentBits.push(`${profileCount} billing profile(s) deactivated`);
    residentBits.push(
      createdInvoices.length
        ? `${createdInvoices.length} final invoice(s) generated`
        : "no final invoice generated"
    );
    if (skipped.length) {
      residentBits.push(
        `not billed — ${skipped.map((s) => `${s?.payer || "payer"}: ${s?.reason || "skipped"}`).join("; ")}`
      );
    }
    await safeLog(
      {
        resident_id: residentId,
        entity_type: "Resident",
        entity_id: residentId,
        action: "discharged",
        performed_by: actor,
        notes: `${residentBits.join(" — ")}.`,
        field_changes: JSON.stringify({
          status: { old: previousStatus ?? null, new: newStatus },
          discharge_date: { old: null, new: dischargeDate || null },
          discharge_type: { old: null, new: dischargeType || null },
          discharge_reason: { old: null, new: reason || null },
        }),
      },
      "Resident discharge"
    );

    // ── 2. BillingProfile — one row per profile deactivated ─────────────────
    for (const profile of profilesBefore) {
      if (!profile?.id) continue;
      const payer = profile.payer_name || "Unnamed payer";
      await safeLog(
        {
          resident_id: residentId,
          entity_type: "BillingProfile",
          entity_id: profile.id,
          action: "edited",
          performed_by: actor,
          notes:
            `Billing profile deactivated by discharge — payer: ${payer}. ` +
            `End date set to ${dischargeDate || "—"}; status active → inactive; billing stopped.`,
          field_changes: JSON.stringify({
            status: { old: profile.status ?? null, new: "inactive" },
            billing_active: { old: profile.billing_active ?? null, new: false },
            end_date: { old: profile.end_date ?? null, new: dischargeDate || null },
            payer_alias_id: profile.payer_alias_id || null,
          }),
        },
        `BillingProfile ${profile.id}`
      );
    }

    // ── 3. Invoice — one row per final invoice created ──────────────────────
    for (const entry of createdInvoices) {
      const inv = entry?.result || {};
      const payer = inv.payer_name || entry?.payer || "payer";
      const number = inv.invoice_number || null;
      const invoiceId = await findInvoiceIdByNumber(number);
      const period =
        inv.period_start && inv.period_end ? `${inv.period_start} → ${inv.period_end}` : "—";
      await safeLog(
        {
          resident_id: residentId,
          entity_type: "Invoice",
          entity_id: invoiceId,
          action: "created",
          performed_by: actor,
          notes:
            `Final discharge invoice ${number || "(number unavailable)"} created for ${payer} — ` +
            `${money(inv.amount)} for service period ${period}` +
            `${inv.days ? ` (${inv.days} day(s))` : ""}.`,
          field_changes: JSON.stringify({
            invoice_number: number,
            amount: inv.amount ?? null,
            period_start: inv.period_start ?? null,
            period_end: inv.period_end ?? null,
            days: inv.days ?? null,
            payer_name: payer,
            source: "discharge_final_invoice",
          }),
        },
        `Invoice ${number || "(unnumbered)"}`
      );
    }
  } catch (err) {
    // Belt and braces: nothing in this module may ever reach the discharge.
    console.warn("[dischargeAudit] Discharge audit logging failed (non-fatal):", err?.message);
  }
}

/**
 * Write the billing-audit row for a REVERSED discharge — the Reactivate
 * Resident wizard, which is how a discharge entered in error (the L.Y.
 * case) gets undone. A reversal restarts billing, so it belongs on the billing
 * trail just as loudly as the discharge did.
 *
 * @param {object}  args
 * @param {string}  args.residentId
 * @param {object}  args.result       the reactivate_resident RPC return value
 * @param {string?} args.performedBy  displayActor(actualUser)
 */
export async function logDischargeReversalAudit({ residentId, result, performedBy } = {}) {
  try {
    if (!residentId) return;
    const actor = await resolveActorLabel(performedBy);
    const res = result?.resident || {};
    const reactivated = result?.profiles_reactivated ?? 0;
    const created = result?.profiles_created ?? 0;

    const bits = ["Discharge reversed — resident reactivated"];
    if (res.new_move_in) bits.push(`move-in ${String(res.new_move_in).slice(0, 10)}`);
    if (res.facility) bits.push(`home: ${res.facility}`);
    if (result?.stay_number) bits.push(`stay #${result.stay_number}`);
    if (res.previous_discharge) {
      bits.push(`reversing discharge dated ${String(res.previous_discharge).slice(0, 10)}`);
    }
    if (res.previous_status) {
      bits.push(`status ${res.previous_status} → ${res.new_status || "active"}`);
    }
    bits.push(`${reactivated} billing profile(s) reactivated, ${created} created`);

    await safeLog(
      {
        resident_id: residentId,
        entity_type: "Resident",
        entity_id: residentId,
        action: "discharge_reversed",
        performed_by: actor,
        notes: `${bits.join(" — ")}.`,
        field_changes: JSON.stringify({
          status: { old: res.previous_status ?? null, new: res.new_status || "active" },
          discharge_date: { old: res.previous_discharge ?? null, new: null },
          move_in_date: { old: res.previous_move_in ?? null, new: res.new_move_in ?? null },
          profiles_reactivated: reactivated,
          profiles_created: created,
        }),
      },
      "Discharge reversal"
    );
  } catch (err) {
    console.warn("[dischargeAudit] Reversal audit logging failed (non-fatal):", err?.message);
  }
}
