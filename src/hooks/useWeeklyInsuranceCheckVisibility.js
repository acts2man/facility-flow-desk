import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { canRecordWeeklyInsuranceCheck } from "@/lib/permissions";
import { isWeeklyInsuranceCheckVisible } from "@/lib/weeklyInsuranceCheck";
import { fetchVisibilityConfig } from "@/lib/weeklyInsuranceCheckApi";

/**
 * Launch switch for the Weekly Insurance Check (sidebar entry + page). UI only:
 * the database enforces roles on every call. Seats outside the allowed roles
 * never even read the config. While the config is loading the page stays hidden.
 */
export function useWeeklyInsuranceCheckVisibility() {
  const { functionalRole, user } = useAuth();
  const roleAllowed = canRecordWeeklyInsuranceCheck(functionalRole);
  const { data: configValue, isLoading } = useQuery({
    queryKey: ["app-config", "weekly_insurance_check_visible_to"],
    queryFn: fetchVisibilityConfig,
    enabled: roleAllowed,
    staleTime: 5 * 60 * 1000,
  });
  const visible = roleAllowed && !isLoading
    && isWeeklyInsuranceCheckVisible({ configValue, email: user?.email, functionalRole });
  return { visible, isLoading: roleAllowed && isLoading, roleAllowed };
}
