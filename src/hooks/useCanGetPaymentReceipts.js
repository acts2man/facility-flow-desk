import { useAuth } from '@/lib/AuthContext';
import { canGetPaymentReceipt } from '@/lib/paymentReceiptAccess';

/**
 * May the signed-in login get a payment receipt (View or Email)? Same seat rule as
 * public.can_use_billing_money_tables() (see src/lib/paymentReceiptAccess.js). Used to hide the whole Receipt control on
 * the payment screens, because the render-payment-receipt function refuses every other login with "not allowed".
 *
 * Uses the REAL login's values (actual*), never the "view as" ones: the check runs against the real session.
 * Outside an AuthProvider (a unit test, a static render) there is no login to ask, so the answer is "no".
 *
 * @returns {boolean}
 */
export function useCanGetPaymentReceipts() {
  let auth = null;
  try {
    auth = useAuth();
  } catch {
    auth = null;
  }
  if (!auth) return false;
  return canGetPaymentReceipt({
    functionalRole: auth.actualFunctionalRole ?? null,
    platformRole: auth.actualUser?.role ?? null,
    additionalRoles: auth.actualAdditionalRoles ?? [],
    tabAccess: auth.actualUser?.tab_access ?? [],
    departments: auth.actualUser?.departments ?? [],
    department: auth.actualUser?.department ?? null,
  });
}

export default useCanGetPaymentReceipts;
