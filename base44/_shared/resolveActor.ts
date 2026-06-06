/**
 * resolveActor — canonical source of truth for backend audit attribution.
 *
 * Used by every Base44 backend audit-write site to convert a
 * (base44, eventOrUser, functionName) triplet into a human-readable
 * `performed_by` string. Mirrors src/lib/billingAudit.js:displayActor
 * for UI-side writes.
 *
 * Resolution order:
 *   1. If `eventOrUser` already looks like a User entity (has first_name
 *      / last_name / full_name / name / display_name), resolve directly.
 *   2. Else if `eventOrUser` carries a user_id / actor_id, look up the
 *      User entity and resolve.
 *   3. Else fall back to "Automation: <functionName>".
 *
 * Display-name preference (NEVER falls back to email — see Patricia
 * Greene incident follow-up). first_name+last_name precedes user.name
 * because Base44 auto-populates user.name with the email username when
 * no display name is set; first_name/last_name reliably hold the human's
 * actual name (see PR #122 / billingAudit.js displayActor for parity):
 *   full_name → `${first_name} ${last_name}` → display_name → name →
 *   "Unknown User (<first-8-chars-of-id>)"
 *
 * IMPORTANT: Base44 Deno functions are standalone scripts and cannot
 * cross-import. This file is the canonical source — the SAME logic is
 * INLINED into each consumer function with a "SYNCED FROM
 * base44/_shared/resolveActor.ts" banner. When you change this file,
 * update every consumer in the same commit.
 *
 * Consumers (as of this PR):
 *   - auditBillingProfileCreated
 *   - auditBillingProfileUpdated
 *   - auditInvoiceCreated
 *   - auditPaymentPosted
 *   - auditInvoiceStatusChanged
 *   - processInvoiceDelivery
 */

function nameFromUser(user: any): string | null {
  if (!user) return null;
  if (user.full_name && String(user.full_name).trim()) return String(user.full_name).trim();
  const composed = `${user.first_name || ''} ${user.last_name || ''}`.trim();
  if (composed) return composed;
  if (user.display_name && String(user.display_name).trim()) return String(user.display_name).trim();
  if (user.name && String(user.name).trim()) return String(user.name).trim();
  if (user.id) return `Unknown User (${String(user.id).slice(0, 8)})`;
  return null;
}

export async function resolveActor(base44: any, eventOrUser: any, functionName: string, body?: any): Promise<string> {
  // Case 1: caller passed a User entity directly (from base44.auth.me()).
  const directName = nameFromUser(eventOrUser);
  if (directName) return directName;

  // Case 2: caller passed an entity-event payload that carries a user id.
  const userId = eventOrUser?.user_id || eventOrUser?.actor_id || eventOrUser?.triggered_by_user_id;
  if (userId) {
    try {
      const users = await base44.asServiceRole.entities.User.filter({ id: userId });
      if (users && users.length > 0) {
        const name = nameFromUser(users[0]);
        if (name) return name;
      }
    } catch {
      // fall through
    }
  }

  // Case 3: Base44 entity events don't reliably carry the triggering user in
  // the event payload. Inspect the entity row itself — Base44 platform
  // automatically populates created_by / updated_by / last_modified_by with
  // the actor's email at write time. Check all plausible field names.
  const actorEmail =
    body?.data?.updated_by ||
    body?.data?.last_modified_by ||
    body?.data?.modified_by ||
    body?.data?.created_by ||
    body?.data?.last_edited_by;
  if (actorEmail && typeof actorEmail === 'string' && actorEmail.includes('@')) {
    try {
      const users = await base44.asServiceRole.entities.User.filter({ email: actorEmail });
      if (users && users.length > 0) {
        const name = nameFromUser(users[0]);
        if (name) return name;
      }
    } catch {
      // fall through
    }
  }

  // Case 4: no user resolvable — automation.
  return `Automation: ${functionName}`;
}
