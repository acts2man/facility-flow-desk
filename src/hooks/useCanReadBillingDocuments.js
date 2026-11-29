import { useAuth } from '@/lib/AuthContext';
import { canReadBillingDocuments, isReadGateEnforced } from '@/lib/storageReadAccess';
import { resolveStorageRef } from '@/lib/storageUrls';

/**
 * May the signed-in login open files in the `billing-documents` bucket? Same seat rule as
 * public.can_use_billing_money_tables() (see src/lib/storageReadAccess.js). Used to hide a WHOLE attachment affordance
 * (paperclip, count, "Attachments" block, upload button) that would otherwise be left empty or useless.
 *
 * Uses the REAL login's values (actual*), never the "view as" ones: Storage is checked against the real session.
 * Outside an AuthProvider (a unit test, a static render) there is no login to ask, so the answer is "no" once the gate is
 * enforced.
 *
 * THE SWITCH (src/lib/storageReadAccess.js ENFORCED_READ_GATES): while 'billing-documents' is not listed there, the answer
 * is "yes" for everyone, so the screens behave exactly as before this code existed.
 *
 * @returns {boolean}
 */
export function useCanReadBillingDocuments() {
  let auth = null;
  try {
    auth = useAuth();
  } catch {
    auth = null;
  }
  // THE SWITCH: until 'billing-documents' is in ENFORCED_READ_GATES (stage 2b), every login may open these files.
  if (!isReadGateEnforced('billing-documents')) return true;
  if (!auth) return false;
  return canReadBillingDocuments({
    functionalRole: auth.actualFunctionalRole ?? null,
    platformRole: auth.actualUser?.role ?? null,
    additionalRoles: auth.actualAdditionalRoles ?? [],
    tabAccess: auth.actualUser?.tab_access ?? [],
    departments: auth.actualUser?.departments ?? [],
    department: auth.actualUser?.department ?? null,
  });
}

/** True when a stored value points into the billing-documents bucket of THIS project. */
export function isBillingDocumentLink(value) {
  return resolveStorageRef(value)?.bucket === 'billing-documents';
}

/**
 * The stored links a login may open. A reader gets every link; a non-reader gets only the ones that are NOT in
 * billing-documents (an old external link keeps working), so an attachment block holding only billing links can be
 * dropped whole.
 *
 * @param {unknown} urls
 * @param {boolean} canRead  result of useCanReadBillingDocuments()
 * @returns {string[]}
 */
export function openableAttachmentUrls(urls, canRead) {
  const list = Array.isArray(urls) ? urls.filter((u) => typeof u === 'string' && u.trim() !== '') : [];
  return canRead ? list : list.filter((u) => !isBillingDocumentLink(u));
}

export default useCanReadBillingDocuments;
