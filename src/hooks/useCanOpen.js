import { useCallback } from "react";
import { useAuth } from "@/lib/AuthContext";
import { canAccess } from "@/lib/permissions";

// Returns canOpen(path): true when the signed-in person's role may open that
// page, by the SAME check the router makes (canAccess). Used by phone screens
// so a card, tab or quick action never leads to "Access Denied". It decides
// what is SHOWN only; nobody's access changes here. A query string or hash on
// the path is ignored.
export function useCanOpen() {
  const { functionalRole, user, additionalRoles = [], tabAccess = [] } = useAuth();
  return useCallback(
    (to) => {
      if (!to) return false;
      const path = String(to).split(/[?#]/)[0] || "/";
      return canAccess(functionalRole, user?.role, path, additionalRoles, tabAccess);
    },
    [functionalRole, user?.role, additionalRoles, tabAccess],
  );
}
