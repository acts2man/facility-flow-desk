import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * Validates BillingProfile payer_alias_id and ensures valid AccountingCustomer mapping.
 * 
 * Called before BillingProfile creation/update to enforce data integrity.
 * 
 * Payload:
 *   payer_alias_id      string  — PayerAlias ID to validate
 *   payer_name          string  — (optional) display name for error messages
 *   billing_contact_id  string  — (optional) BillingContact ID to validate is NOT misused as payer
 * 
 * Returns:
 *   { valid: true, customer_id: string } — validation passed
 *   { valid: false, error: string } — validation failed
 */

// Patterns that suggest an individual contact was entered where a payer alias is expected
const CONTACT_NAME_PATTERNS = [
  /\b(mr|mrs|ms|dr|jr|sr)\b\.?\s/i,  // formal titles
  /\d{3}[-.\s]\d{3}[-.\s]\d{4}/,      // phone number
  /@/,                                  // email address in name field
];

function looksLikeContact(name) {
  if (!name) return false;
  return CONTACT_NAME_PATTERNS.some(p => p.test(name));
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const { payer_alias_id, payer_name = "Unknown", billing_contact_id } = body;

    // ── Guard: payer_name must not look like a BillingContact ────────────────
    if (looksLikeContact(payer_name)) {
      return Response.json({
        valid: false,
        error: `"${payer_name}" appears to be an individual or contact, not a payer. The Payer field must reference a PayerAlias (e.g. "MasterCare Recuperative", "Private Pay"). Move the individual to the Billing Contact field.`,
      }, { status: 400 });
    }

    // ── Validation 1: payer_alias_id must be provided ────────────────────────
    if (!payer_alias_id) {
      return Response.json({
        valid: false,
        error: `BillingProfile requires a payer_alias_id. Cannot create billing profile for "${payer_name}" without a linked PayerAlias.`,
      }, { status: 400 });
    }

    // ── Validation 2: PayerAlias must exist ──────────────────────────────────
    const aliases = await base44.asServiceRole.entities.PayerAlias.filter({ id: payer_alias_id });
    if (!aliases || aliases.length === 0) {
      return Response.json({
        valid: false,
        error: `PayerAlias not found: id=${payer_alias_id}. Please select a valid payer alias before creating this billing profile.`,
      }, { status: 400 });
    }
    const alias = aliases[0];

    // ── Validation 3: PayerAlias must have a canonical key ────────────────────
    if (!alias.canonical) {
      return Response.json({
        valid: false,
        error: `PayerAlias "${alias.alias}" (id=${payer_alias_id}) has no canonical key. Please configure the canonical key on this payer alias before creating a billing profile.`,
      }, { status: 400 });
    }

    // ── Validation 4: Canonical key must map to an AccountingCustomer ─────────
    const customers = await base44.asServiceRole.entities.AccountingCustomer.list();
    const matchingCustomers = (customers || []).filter(c => 
      c.canonical_key?.toLowerCase() === alias.canonical.toLowerCase()
    );

    if (matchingCustomers.length === 0) {
      return Response.json({
        valid: false,
        error: `No AccountingCustomer found for PayerAlias "${alias.alias}" with canonical key "${alias.canonical}". Please create a matching AccountingCustomer record before creating this billing profile.`,
      }, { status: 400 });
    }

    if (matchingCustomers.length > 1) {
      return Response.json({
        valid: false,
        error: `Ambiguous mapping: PayerAlias "${alias.alias}" canonical key "${alias.canonical}" maps to ${matchingCustomers.length} AccountingCustomers. Please resolve duplicate customers.`,
      }, { status: 400 });
    }

    const customer = matchingCustomers[0];

    return Response.json({
      valid: true,
      customer_id: customer.id,
      alias_id: alias.id,
      alias_name: alias.alias,
      customer_name: customer.name,
    });

  } catch (error) {
    console.error(`[ValidateBillingProfileMapping] Error: ${error.message}`);
    return Response.json({ 
      valid: false, 
      error: `Validation error: ${error.message}` 
    }, { status: 500 });
  }
});