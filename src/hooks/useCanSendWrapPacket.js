import { useAuth } from '@/lib/AuthContext';
import { canSendWrapPacket } from '@/lib/wrapPacketSendAccess';

/**
 * May the signed-in login send a wrap packet? Same list as the submit-wrap-packet gate (see
 * src/lib/wrapPacketSendAccess.js). Used to hide the send control on the resident Billing tab and in the activation
 * wizard's Step 6, because the function refuses every other login with "Not allowed".
 *
 * Uses the REAL login's values (actual*), never the "view as" ones: the check runs against the real session.
 * Outside an AuthProvider (a unit test, a static render) there is no login to ask, so the answer is "no".
 *
 * @returns {boolean}
 */
export function useCanSendWrapPacket() {
  let auth = null;
  try {
    auth = useAuth();
  } catch {
    auth = null;
  }
  if (!auth) return false;
  return canSendWrapPacket({
    functionalRole: auth.actualFunctionalRole ?? null,
    platformRole: auth.actualUser?.role ?? null,
  });
}

export default useCanSendWrapPacket;
