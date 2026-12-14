import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  listPersons, listCertificates, listHomes, listSessions, listPacketItems, getSettings, listFacilities,
} from "@/lib/adminCertificatesData";

// One cache prefix for the whole feature, so any write can refresh every screen with one invalidate.
export const ADMIN_CERT_KEY = "admin-cert";
const STALE = 60 * 1000;

/**
 * Everything the Administrator Certificates screens read. `enabled` is false for a seat the database would refuse
 * (canViewAdminCertificates), so such a seat makes no request at all.
 */
export function useAdminCertData(enabled = true) {
  const opts = (name, queryFn, staleTime = STALE) => ({ queryKey: [ADMIN_CERT_KEY, name], queryFn, enabled, staleTime });
  const persons = useQuery(opts("persons", listPersons));
  const certificates = useQuery(opts("certificates", listCertificates));
  const homes = useQuery(opts("homes", listHomes));
  const sessions = useQuery(opts("sessions", listSessions));
  const packetItems = useQuery(opts("packet-items", listPacketItems));
  const settings = useQuery(opts("settings", getSettings));
  const facilities = useQuery(opts("facilities", listFacilities, 10 * 60 * 1000));
  const all = [persons, certificates, homes, sessions, packetItems, settings, facilities];
  return {
    persons: persons.data || [],
    certificates: certificates.data || [],
    homes: homes.data || [],
    sessions: sessions.data || [],
    packetItems: packetItems.data || [],
    settings: settings.data || null,
    facilities: facilities.data || [],
    isLoading: enabled && all.some((x) => x.isLoading),
    error: all.find((x) => x.error)?.error || null,
  };
}

/** Refresh every admin_cert read after a write. */
export function useInvalidateAdminCert() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: [ADMIN_CERT_KEY] });
}
