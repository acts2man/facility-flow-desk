import { useAuth } from '@/lib/AuthContext';
import { canOpenStoredFile } from '@/lib/storageReadAccess';

/**
 * May the signed-in login open the file a stored value points at? See src/lib/storageReadAccess.js.
 * Uses the REAL login's values (actual*), never the "view as" ones: Storage is checked against the real session.
 *
 * Outside an AuthProvider (a unit test, a static render) there is no login to ask. Then the answer is "no" for a bucket
 * with a narrower read rule and "yes" for everything else, which is the safe direction.
 *
 * @param {unknown} value  stored link or bare path
 * @param {{ bucket?: string }} [opts]
 * @returns {boolean}
 */
export function useCanOpenStoredFile(value, { bucket } = {}) {
  let auth = null;
  try {
    auth = useAuth();
  } catch {
    auth = null;
  }
  return canOpenStoredFile(
    value,
    {
      functionalRole: auth?.actualFunctionalRole ?? null,
      platformRole: auth?.actualUser?.role ?? null,
      additionalRoles: auth?.actualAdditionalRoles ?? [],
      tabAccess: auth?.actualUser?.tab_access ?? [],
      departments: auth?.actualUser?.departments ?? [],
      department: auth?.actualUser?.department ?? null,
    },
    { bucket },
  );
}

export default useCanOpenStoredFile;
