/**
 * migrateSystemAlertDomains
 *
 * One-time migration to standardize alert_domain values
 * in existing SystemAlert records.
 *
 * Maps all non-standard domains to:
 * - billing / compliance / placement / system
 *
 * Mapping:
 * - "authorization" → "billing"
 * - "billing_setup" → "billing"
 * - "recup_expiring" → "billing"
 * - "activation" → "placement"
 * - "pcp" → "placement"
 * - "document_expiry" → "compliance"
 * - Any other unmapped → "system"
 *
 * Runs once before the sync function is scheduled.
 * Reports how many records were remapped.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const DOMAIN_MAP = {
  'authorization': 'billing',
  'billing_setup': 'billing',
  'recup_expiring': 'billing',
  'activation': 'placement',
  'pcp': 'placement',
  'document_expiry': 'compliance',
};

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    // Admin-only
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    console.log('[migrateSystemAlertDomains] Starting domain migration...');

    // Fetch all SystemAlert records
    const allAlerts = await base44.asServiceRole.entities.SystemAlert.list('-triggered_at', 5000);
    
    const standardDomains = new Set(['billing', 'compliance', 'placement', 'system']);
    const toMigrate = [];
    const stats = {
      total: allAlerts.length,
      already_standard: 0,
      migrated: 0,
      domain_breakdown: {},
    };

    // Identify records needing migration
    for (const alert of allAlerts) {
      if (standardDomains.has(alert.alert_domain)) {
        stats.already_standard++;
        continue;
      }

      const newDomain = DOMAIN_MAP[alert.alert_domain] || 'system';
      toMigrate.push({ alert, oldDomain: alert.alert_domain, newDomain });

      if (!stats.domain_breakdown[alert.alert_domain]) {
        stats.domain_breakdown[alert.alert_domain] = 0;
      }
      stats.domain_breakdown[alert.alert_domain]++;
    }

    // Perform migration
    for (const { alert, oldDomain, newDomain } of toMigrate) {
      await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
        alert_domain: newDomain,
      });
      stats.migrated++;
      console.log(`[migrateSystemAlertDomains] Migrated ${alert.id}: "${oldDomain}" → "${newDomain}"`);
    }

    console.log(`[migrateSystemAlertDomains] ✓ Complete: ${stats.migrated} records migrated, ${stats.already_standard} already standard`);

    return Response.json({
      success: true,
      stats,
      message: `Migrated ${stats.migrated} records. ${stats.already_standard} were already standardized.`,
    });
  } catch (error) {
    console.error('[migrateSystemAlertDomains] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});