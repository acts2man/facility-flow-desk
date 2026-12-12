import React from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/lib/AuthContext";
import { canViewAdminCertificates, ADMIN_CERT_PATH } from "@/lib/permissions";
import { todayLA } from "@/lib/dateLA";
import { formatDateOnly } from "@/lib/timezone";
import { getStaffCertificateSummary, getSettings, listFacilities } from "@/lib/adminCertificatesData";
import { expirationStatus, pickPrimaryCertificate, stageLabel, daysLeftText } from "@/lib/adminCertificates";
import { ADMIN_CERT_KEY } from "@/hooks/useAdminCertData";
import ExpirationBadge from "@/components/admincerts/ExpirationBadge";

/**
 * READ-ONLY card on the staff detail page, shown only when a certificate person is linked to this staff row AND the
 * viewer is one of the five seats. For anyone else it makes no request and renders nothing. No editing here: the link
 * opens the Administrator Certificates tab.
 */
export default function StaffAdminCertCard({ staffId }) {
  const { functionalRole } = useAuth();
  const allowed = canViewAdminCertificates(functionalRole);
  const { data } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "staff-card", staffId],
    queryFn: () => getStaffCertificateSummary(staffId),
    enabled: allowed && !!staffId,
    staleTime: 60 * 1000,
  });
  const { data: settings } = useQuery({ queryKey: [ADMIN_CERT_KEY, "settings"], queryFn: getSettings, enabled: allowed, staleTime: 60 * 1000 });
  const { data: facilities = [] } = useQuery({ queryKey: [ADMIN_CERT_KEY, "facilities"], queryFn: listFacilities, enabled: allowed, staleTime: 10 * 60 * 1000 });
  if (!allowed || !data || !data.people?.length) return null;
  const today = todayLA();
  const nameOf = new Map(facilities.map((f) => [f.id, f.name]));
  return (
    <div className="space-y-4 mb-6" data-testid="staff-admin-cert-card">
      {data.people.map((person) => {
        const certs = data.certs.filter((c) => c.person_id === person.id);
        const cert = pickPrimaryCertificate(certs, today);
        const status = expirationStatus(cert?.expiration_date ?? null, today, settings);
        const homeIds = cert ? [...new Set(data.homes.filter((h) => h.certificate_id === cert.id).map((h) => h.facility_id))] : [];
        const onRecord = cert ? data.homes.filter((h) => h.certificate_id === cert.id && h.is_on_record).map((h) => nameOf.get(h.facility_id) || "a home") : [];
        return (
          <Card key={person.id}>
            <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Administrator certificate</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Stage</span><span className="font-medium">{cert ? stageLabel(cert.stage) : "No certificate yet"}</span></div>
              <div className="flex justify-between items-center gap-2">
                <span className="text-muted-foreground">Expires</span>
                <span className="font-medium flex items-center gap-2">
                  {cert?.expiration_date ? formatDateOnly(cert.expiration_date) : "—"}
                  {cert?.expiration_date && <span className="text-xs text-muted-foreground font-normal">{daysLeftText(status.daysLeft)}</span>}
                  <ExpirationBadge status={status} />
                </span>
              </div>
              <div className="flex justify-between gap-4"><span className="text-muted-foreground">Homes</span><span className="font-medium text-right">{homeIds.length ? homeIds.map((id) => nameOf.get(id) || "Unknown home").join(", ") : "—"}</span></div>
              {onRecord.length > 0 && <div className="flex justify-between gap-4"><span className="text-muted-foreground">Administrator on record for</span><span className="font-medium text-right">{onRecord.join(", ")}</span></div>}
              <Link className="text-primary hover:underline inline-block pt-1" to={`${ADMIN_CERT_PATH}?person=${person.id}`}>Open in Administrator Certificates →</Link>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
