/**
 * fixPauseLogicEnum
 *
 * One-time migration: rewrites any PayerAlias.pause_logic_type stored as the
 * legacy invalid value "recoup_rules" to the schema-valid "recuperative_rules".
 *
 * Background: src/lib/payerRules.js had a dropdown LABEL key typo
 * (recoup_rules instead of recuperative_rules). The PayerAliasFormDialog
 * built its <Select> options from those keys, so any save that picked
 * "Recuperative Rules" wrote the invalid enum and Base44 silently rejected
 * or stored a coerced value. The dropdown is now fixed; this migration
 * cleans up any residual records.
 *
 * Admin-gated. Read-only by default (?dry_run=true on the URL or
 * { dry_run: true } in the JSON body). Idempotent — second run is a no-op.
 *
 * Delete this function after verifying the cleanup ran correctly.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LEGACY_VALUE = 'recoup_rules';
const TARGET_VALUE = 'recuperative_rules';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Strict admin gate
    let isAdmin = false;
    try {
      const user = await base44.auth.me();
      isAdmin = user?.role === 'admin';
    } catch {
      isAdmin = false;
    }
    if (!isAdmin) {
      return Response.json({ error: 'Forbidden — admin access required' }, { status: 403 });
    }

    // dry_run can be supplied via query string ?dry_run=true OR JSON body { dry_run: true }
    const url = new URL(req.url);
    const dryRunQuery = url.searchParams.get('dry_run');
    let dryRunBody = false;
    try {
      const body = await req.json();
      if (body && typeof body === 'object' && body.dry_run === true) dryRunBody = true;
    } catch {
      // No JSON body — fine.
    }
    const dryRun = dryRunQuery === 'true' || dryRunBody === true;

    const allAliases = await base44.asServiceRole.entities.PayerAlias.list();
    const targets = (allAliases || []).filter((a: any) => a.pause_logic_type === LEGACY_VALUE);

    const changes: Array<{ id: string; alias: string; canonical: string; old_value: string; new_value: string; updated: boolean }> = [];

    for (const alias of targets) {
      let updated = false;
      if (!dryRun) {
        await base44.asServiceRole.entities.PayerAlias.update(alias.id, {
          pause_logic_type: TARGET_VALUE,
        });
        updated = true;
      }
      changes.push({
        id: alias.id,
        alias: alias.alias || null,
        canonical: alias.canonical || null,
        old_value: LEGACY_VALUE,
        new_value: TARGET_VALUE,
        updated,
      });
    }

    return Response.json({
      run_at: new Date().toISOString(),
      dry_run: dryRun,
      summary: {
        total_aliases_scanned: allAliases?.length ?? 0,
        records_with_legacy_value: targets.length,
        records_updated: dryRun ? 0 : changes.length,
        legacy_value: LEGACY_VALUE,
        target_value: TARGET_VALUE,
      },
      changes,
    });
  } catch (error) {
    console.error('[fixPauseLogicEnum] ERROR:', (error as Error).message);
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
});
