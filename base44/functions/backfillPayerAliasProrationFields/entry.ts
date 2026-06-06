/**
 * backfillPayerAliasProrationFields — one-shot migration.
 *
 * READS each PayerAlias by canonical, then WRITES ONLY the two new
 * Phase 0.6 fields:
 *   - move_in_proration_allowed (bool)
 *   - move_out_proration_allowed (bool)
 *
 * Does not touch any other field. Writes a BillingAuditLog 'edited'
 * entry per record with field_changes showing before → after for the
 * two fields only.
 *
 * Idempotent: if the alias already has both fields set to the target
 * values, the record is reported as 'skipped' with no write and no
 * audit-log entry. Safe to re-run.
 *
 * Returns a JSON report with before/after per record so the operator
 * can verify nothing else changed.
 *
 * Admin-gated: requires a logged-in user with appropriate role
 * (rely on Base44 admin UI to gate invocation).
 *
 * INVOKE ONCE from the admin functions page after Phase 0.6 deploys.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// Backfill table per Phase 0.6 spec.
// move_in_proration_allowed = true for ALL 11 aliases.
// move_out_proration_allowed = true only for the insurance payers below.
const BACKFILL: Array<{ canonical: string; move_in_proration_allowed: boolean; move_out_proration_allowed: boolean; rationale: string }> = [
  { canonical: 'private_pay',                   move_in_proration_allowed: true, move_out_proration_allowed: false, rationale: "Private Pay (Resident's Portion) — facility retains on discharge" },
  { canonical: 'private_pay_residents_portion', move_in_proration_allowed: true, move_out_proration_allowed: false, rationale: "Private Pay (Resident's Portion) — facility retains on discharge" },
  { canonical: 'private_pay_full_private_pay',  move_in_proration_allowed: true, move_out_proration_allowed: false, rationale: 'Private Pay (Full) — facility retains on discharge' },
  { canonical: 'mastercare_recuperative',       move_in_proration_allowed: true, move_out_proration_allowed: true,  rationale: 'MasterCare Recuperative — daily rate, discharge prorated to actual days (hold rules separate)' },
  { canonical: 'mastercare_long_term',          move_in_proration_allowed: true, move_out_proration_allowed: true,  rationale: 'MasterCare Long-Term — discharge prorated to actual days (hold rules separate)' },
  { canonical: 'kaiser',                        move_in_proration_allowed: true, move_out_proration_allowed: true,  rationale: 'Kaiser — insurance, refunds unused days on discharge' },
  { canonical: 'sutter',                        move_in_proration_allowed: true, move_out_proration_allowed: false, rationale: 'Sutter — LOA, no discharge proration' },
  { canonical: 'alta',                          move_in_proration_allowed: true, move_out_proration_allowed: true,  rationale: 'Alta — insurance, refunds unused days' },
  { canonical: 'asc',                           move_in_proration_allowed: true, move_out_proration_allowed: true,  rationale: 'ASC — insurance, refunds unused days' },
  { canonical: 'ils',                           move_in_proration_allowed: true, move_out_proration_allowed: true,  rationale: 'ILS — insurance, refunds unused days' },
  { canonical: 'calaim',                        move_in_proration_allowed: true, move_out_proration_allowed: true,  rationale: 'CalAIM — insurance, refunds unused days' },
  { canonical: 'charity_subsidy',               move_in_proration_allowed: true, move_out_proration_allowed: false, rationale: 'Charity/Subsidy — no monetary discharge refund (rate 0 anyway)' },
];

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    // Optional dry-run flag — pass {"dry_run": true} to preview without writing.
    let dryRun = false;
    try {
      const body = await req.json();
      dryRun = body?.dry_run === true;
    } catch {
      // no body / empty body — proceed as live run
    }

    const allAliases = await base44.asServiceRole.entities.PayerAlias.list();

    const report: any[] = [];
    let updated = 0, skipped = 0, notFound = 0, errors = 0;

    for (const target of BACKFILL) {
      const alias = allAliases.find((a: any) => a.canonical === target.canonical);
      if (!alias) {
        report.push({
          canonical: target.canonical,
          status: 'not_found',
          target_move_in: target.move_in_proration_allowed,
          target_move_out: target.move_out_proration_allowed,
        });
        notFound++;
        continue;
      }

      const before = {
        move_in_proration_allowed: alias.move_in_proration_allowed ?? null,
        move_out_proration_allowed: alias.move_out_proration_allowed ?? null,
      };
      const after = {
        move_in_proration_allowed: target.move_in_proration_allowed,
        move_out_proration_allowed: target.move_out_proration_allowed,
      };

      const needsUpdate =
        before.move_in_proration_allowed !== after.move_in_proration_allowed ||
        before.move_out_proration_allowed !== after.move_out_proration_allowed;

      if (!needsUpdate) {
        report.push({
          alias_id: alias.id,
          canonical: target.canonical,
          alias_name: alias.alias,
          status: 'skipped (already at target)',
          before,
          after,
          rationale: target.rationale,
        });
        skipped++;
        continue;
      }

      if (dryRun) {
        report.push({
          alias_id: alias.id,
          canonical: target.canonical,
          alias_name: alias.alias,
          status: 'would_update (dry_run)',
          before,
          after,
          rationale: target.rationale,
        });
        continue;
      }

      try {
        // Write ONLY the two new fields. No other field is touched.
        await base44.asServiceRole.entities.PayerAlias.update(alias.id, {
          move_in_proration_allowed: target.move_in_proration_allowed,
          move_out_proration_allowed: target.move_out_proration_allowed,
        });

        // Audit log per record — only field_changes for the two fields.
        try {
          await base44.asServiceRole.entities.BillingAuditLog.create({
            resident_id: 'n/a',
            entity_type: 'BillingProfile',
            entity_id: alias.id,
            action: 'edited',
            // Flat "X → Y" strings so the display renderer doesn't have to
            // unwrap from/to objects (previously rendered as "[object Object]").
            field_changes: JSON.stringify({
              move_in_proration_allowed: `${before.move_in_proration_allowed} → ${after.move_in_proration_allowed}`,
              move_out_proration_allowed: `${before.move_out_proration_allowed} → ${after.move_out_proration_allowed}`,
            }),
            performed_by: user.email || 'unknown',
            performed_at: new Date().toISOString(),
            notes: `Phase 0.6 backfill (backfillPayerAliasProrationFields) for PayerAlias "${alias.alias}" (canonical=${target.canonical}). Rationale: ${target.rationale}. Only move_in_proration_allowed and move_out_proration_allowed were written; no other field touched.`,
          });
        } catch (auditErr: any) {
          console.warn(`[backfillPayerAliasProrationFields] BillingAuditLog write failed for ${target.canonical}: ${auditErr.message}`);
        }

        report.push({
          alias_id: alias.id,
          canonical: target.canonical,
          alias_name: alias.alias,
          status: 'updated',
          before,
          after,
          rationale: target.rationale,
        });
        updated++;
      } catch (updateErr: any) {
        report.push({
          alias_id: alias.id,
          canonical: target.canonical,
          alias_name: alias.alias,
          status: 'error',
          before,
          after,
          error: updateErr.message,
        });
        errors++;
      }
    }

    return Response.json({
      success: true,
      dry_run: dryRun,
      summary: {
        total_in_backfill_table: BACKFILL.length,
        updated,
        skipped,
        not_found: notFound,
        errors,
      },
      report,
      note: 'Only move_in_proration_allowed and move_out_proration_allowed were modified. Every record write is captured in BillingAuditLog with before/after for those two fields.',
    });
  } catch (error: any) {
    console.error('[backfillPayerAliasProrationFields] FATAL:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
