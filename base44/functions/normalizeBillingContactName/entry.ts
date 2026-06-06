import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * Normalizes and deduplicates billing contact names.
 * 
 * Handles cases like:
 * - "CEPS" vs "Ceps" vs "CEPS Inc" → matches to canonical "CEPS"
 * - "John Smith" vs "John smith" → deduplicates
 * 
 * Payload:
 *   name (string): Contact name to normalize
 *   type (string): Contact type (payee_service | fiduciary | family | resident | other)
 * 
 * Returns:
 *   { existing_contact_id, normalized_name, is_new }
 *   - existing_contact_id: ID if exact/fuzzy match found
 *   - normalized_name: Canonical name to use
 *   - is_new: True if should create new contact
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const { name, type } = body;

    if (!name || !type) {
      return Response.json({ error: 'Missing name or type' }, { status: 400 });
    }

    // Fetch all contacts
    const contacts = await base44.asServiceRole.entities.BillingContact.list();
    if (!contacts) {
      return Response.json({ existing_contact_id: null, normalized_name: name.trim(), is_new: true });
    }

    const normalized = name.trim().toLowerCase();

    // Exact match (case-insensitive)
    const exactMatch = contacts.find(c => 
      c.name.toLowerCase() === normalized && c.type === type
    );
    if (exactMatch) {
      return Response.json({
        existing_contact_id: exactMatch.id,
        normalized_name: exactMatch.name,
        is_new: false,
      });
    }

    // Fuzzy match (contains check for common patterns)
    const fuzzyMatch = contacts.find(c => {
      const cLower = c.name.toLowerCase();
      const nLower = normalized;
      // Match if one contains the other (e.g. "CEPS" matches "CEPS Inc")
      return c.type === type && (cLower.includes(nLower) || nLower.includes(cLower));
    });
    if (fuzzyMatch) {
      console.log(`[NormalizeBillingContact] Fuzzy matched "${name}" to "${fuzzyMatch.name}"`);
      return Response.json({
        existing_contact_id: fuzzyMatch.id,
        normalized_name: fuzzyMatch.name,
        is_new: false,
        fuzzy_matched: true,
      });
    }

    // No match — return normalized name for new creation
    return Response.json({
      existing_contact_id: null,
      normalized_name: name.trim(),
      is_new: true,
    });

  } catch (error) {
    console.error(`[NormalizeBillingContact] Error: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});