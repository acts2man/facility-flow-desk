/**
 * auditBillingProfileMisclassification
 *
 * Scans all BillingProfiles for misclassification issues:
 *
 * 1. payer_alias_id is missing/null — profile has no PayerAlias linked
 * 2. payer_alias_id points to a non-existent PayerAlias — dangling FK
 * 3. payer_name looks like an individual/contact rather than a payer alias
 *    (heuristic: contains "@", matches a known contact name pattern, or is not
 *     in the PayerAlias alias list)
 * 4. billing_contact_id is set but points to a non-existent BillingContact
 * 5. Invoice check: for any flagged profiles, check if invoices already exist
 *
 * Returns a full audit report with actionable findings per profile.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// Patterns that suggest an individual name or contact was entered as a payer
const CONTACT_NAME_PATTERNS = [
  /\b(mr|mrs|ms|dr|jr|sr)\b\.?\s/i,   // titles
  /\d{3}[-.\s]\d{3}[-.\s]\d{4}/,       // phone number
  /@/,                                   // email address
];

function looksLikeContact(name) {
  if (!name) return false;
  return CONTACT_NAME_PATTERNS.some(p => p.test(name));
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    // Load all data in parallel
    const [profiles, aliases, contacts, residents, invoices] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.BillingContact.list(),
      base44.asServiceRole.entities.Resident.list(),
      base44.asServiceRole.entities.AccountingInvoice.list(),
    ]);

    const aliasMap = Object.fromEntries(aliases.map(a => [a.id, a]));
    const aliasNames = new Set(aliases.map(a => a.alias?.toLowerCase().trim()).filter(Boolean));
    const contactMap = Object.fromEntries(contacts.map(c => [c.id, c]));
    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
    const invoicesByProfile = {};
    for (const inv of invoices) {
      if (!invoicesByProfile[inv.billing_profile_id]) invoicesByProfile[inv.billing_profile_id] = [];
      invoicesByProfile[inv.billing_profile_id].push(inv);
    }

    const flags = [];
    const clean = [];

    for (const profile of profiles) {
      const profileInvoices = invoicesByProfile[profile.id] || [];
      const hasInvoices = profileInvoices.length > 0;
      const resident = residentMap[profile.resident_id];
      const residentName = resident ? `${resident.first_name} ${resident.last_name}` : `resident:${profile.resident_id}`;

      const issues = [];

      // Check 1: Missing payer_alias_id
      if (!profile.payer_alias_id) {
        issues.push({
          type: 'missing_payer_alias',
          severity: 'critical',
          message: `No payer_alias_id linked. Profile has payer_name="${profile.payer_name}" but no PayerAlias record is assigned.`,
          recommended_action: 'Open profile and select the correct PayerAlias from the Payer dropdown.',
        });
      }

      // Check 2: Dangling payer_alias_id (alias was deleted)
      if (profile.payer_alias_id && !aliasMap[profile.payer_alias_id]) {
        issues.push({
          type: 'dangling_payer_alias_id',
          severity: 'critical',
          message: `payer_alias_id="${profile.payer_alias_id}" does not match any PayerAlias record. The alias may have been deleted.`,
          recommended_action: 'Re-assign the correct PayerAlias to this profile.',
        });
      }

      // Check 3: payer_name looks like a contact/individual, not a payer alias
      if (looksLikeContact(profile.payer_name)) {
        issues.push({
          type: 'payer_name_looks_like_contact',
          severity: 'high',
          message: `payer_name="${profile.payer_name}" appears to be an individual or contact (email/phone/title detected). A PayerAlias name should be entered here instead.`,
          recommended_action: 'Update payer_name to the correct PayerAlias name and move the individual to billing_contact_name.',
        });
      }

      // Check 4: payer_name is not in the known PayerAlias list (and alias IS linked)
      if (profile.payer_alias_id && aliasMap[profile.payer_alias_id]) {
        const linkedAlias = aliasMap[profile.payer_alias_id];
        const payerNameNorm = (profile.payer_name || '').trim().toLowerCase();
        const aliasNameNorm = (linkedAlias.alias || '').trim().toLowerCase();
        if (payerNameNorm && payerNameNorm !== aliasNameNorm && !aliasNames.has(payerNameNorm)) {
          issues.push({
            type: 'payer_name_alias_mismatch',
            severity: 'warning',
            message: `payer_name="${profile.payer_name}" does not match the linked alias name "${linkedAlias.alias}". This may cause display or reporting inconsistencies.`,
            recommended_action: `Update payer_name to "${linkedAlias.alias}" to match the PayerAlias.`,
            suggested_payer_name: linkedAlias.alias,
          });
        }
      }

      // Check 5: billing_contact_id set but contact doesn't exist
      if (profile.billing_contact_id && !contactMap[profile.billing_contact_id]) {
        issues.push({
          type: 'dangling_billing_contact_id',
          severity: 'high',
          message: `billing_contact_id="${profile.billing_contact_id}" does not match any BillingContact record. The contact may have been deleted.`,
          recommended_action: 'Re-assign or clear the billing contact on this profile.',
        });
      }

      const entry = {
        profile_id: profile.id,
        resident_id: profile.resident_id,
        resident_name: residentName,
        payer_name: profile.payer_name,
        payer_alias_id: profile.payer_alias_id || null,
        linked_alias: profile.payer_alias_id ? (aliasMap[profile.payer_alias_id]?.alias || 'NOT FOUND') : 'NONE',
        billing_type: profile.billing_type,
        status: profile.status,
        billing_active: profile.billing_active,
        recurring_enabled: profile.recurring_enabled,
        has_invoices: hasInvoices,
        invoice_count: profileInvoices.length,
        invoice_ids: profileInvoices.map(i => i.id),
        issues,
        flagged_for_manual_review: hasInvoices && issues.some(i => i.severity === 'critical' || i.severity === 'high'),
      };

      if (issues.length > 0) {
        flags.push(entry);
      } else {
        clean.push({ profile_id: profile.id, resident_name: residentName, payer_name: profile.payer_name });
      }
    }

    const critical = flags.filter(f => f.issues.some(i => i.severity === 'critical'));
    const high = flags.filter(f => f.issues.some(i => i.severity === 'high') && !f.issues.some(i => i.severity === 'critical'));
    const warnings = flags.filter(f => f.issues.every(i => i.severity === 'warning'));
    const needsManualReview = flags.filter(f => f.flagged_for_manual_review);

    console.log(`[auditBillingProfileMisclassification] Scanned ${profiles.length} profiles. Critical: ${critical.length}, High: ${high.length}, Warnings: ${warnings.length}, Clean: ${clean.length}`);

    return Response.json({
      success: true,
      summary: {
        total_profiles: profiles.length,
        flagged_profiles: flags.length,
        clean_profiles: clean.length,
        critical_issues: critical.length,
        high_issues: high.length,
        warnings: warnings.length,
        flagged_with_existing_invoices: needsManualReview.length,
      },
      critical_profiles: critical,
      high_priority_profiles: high,
      warning_profiles: warnings,
      manual_review_required: needsManualReview,
      clean_profiles: clean,
      audit_timestamp: new Date().toISOString(),
    });

  } catch (error) {
    console.error('[auditBillingProfileMisclassification] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});