import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { canViewAdminCertificates } from "@/lib/permissions";
import { listAdministratorsOnRecord } from "@/lib/adminCertificatesData";
import { ADMIN_CERT_KEY } from "@/hooks/useAdminCertData";

/**
 * { facility_id: { legal_name, display_name } } for the "Administrator on record" lines on the facility pages.
 * READ ONLY. A seat outside the five roles makes no request and gets {} (the database would return nothing anyway),
 * so the line simply does not appear. Nothing here writes to a facility or to admin_cert_home.
 */
export function useAdministratorOnRecord() {
  const { functionalRole } = useAuth();
  const allowed = canViewAdminCertificates(functionalRole);
  const { data } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "on-record"],
    queryFn: listAdministratorsOnRecord,
    enabled: allowed,
    staleTime: 5 * 60 * 1000,
  });
  return { allowed, byFacility: data || {} };
}
