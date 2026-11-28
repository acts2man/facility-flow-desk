/**
 * Who may OPEN a stored file, by bucket: a client MIRROR of the Storage policy, used only to decide what to SHOW.
 * The database decides what is ALLOWED (createSignedUrl needs a SELECT policy on storage.objects).
 *
 * Why this exists: most buckets let any signed-in login read (policy app_buckets_all), so a signed link works for
 * everyone and nothing here applies. `billing-documents` is narrower: since storage stage 2 (migration 20261126015300)
 * only seats that pass public.can_use_billing_money_tables() may list or open it through the Storage API. While the
 * bucket is public, a stored link still opens for anyone; once it is private, a login outside that rule would get a dead
 * link. Owner decision 2026-11-28: those logins must not see the link at all (they are NOT given finance read access).
 *
 * The rule mirrored for billing-documents is the same one `billingContactWriteAccess.js` already mirrors (and tests
 * against the migration text), so there is one copy of it on the client. Known blind spot, safe direction: a temporary
 * finance_access_grant is a table the client does not load, so a login whose ONLY money access is such a grant is hidden
 * the link. Live on 2026-11-28 there were 0 active grants.
 *
 * Pass the REAL login's values (actualUser / actualFunctionalRole / actualAdditionalRoles), not the "view as" values:
 * the database session is always the real login.
 */
import { canWriteBillingContacts } from '@/lib/billingContactWriteAccess';
import { resolveStorageRef } from '@/lib/storageUrls';

/** Same seat rule as public.can_use_billing_money_tables(). */
export function canReadBillingDocuments(seat) {
  return canWriteBillingContacts(seat || {});
}

/**
 * Buckets whose read rule is narrower than "any signed-in login". A bucket missing from this map is open to every
 * signed-in login (its Storage policy is app_buckets_all or comm_attachments_auth_all).
 */
export const READ_GATED_BUCKETS = {
  'billing-documents': canReadBillingDocuments,
};

/**
 * May this seat open the file a stored value points at?
 * True for anything that is not one of our Storage links (external URL, other project, blob:, blank): the gate only
 * ever hides a link into a bucket listed in READ_GATED_BUCKETS.
 *
 * @param {unknown} value  stored link or bare path
 * @param {object} seat    { functionalRole, platformRole, additionalRoles, tabAccess, departments, department }
 * @param {{ bucket?: string }} [opts]
 */
export function canOpenStoredFile(value, seat, { bucket } = {}) {
  const ref = resolveStorageRef(value, bucket);
  if (!ref) return true;
  const rule = READ_GATED_BUCKETS[ref.bucket];
  return rule ? !!rule(seat) : true;
}
