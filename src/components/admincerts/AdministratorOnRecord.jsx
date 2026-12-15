import React from "react";
import { BadgeCheck } from "lucide-react";
import { useAdministratorOnRecord } from "@/hooks/useAdministratorOnRecord";
import { onRecordLabel } from "@/lib/adminCertificates";

/**
 * READ-ONLY "Administrator on record" for the facility pages, taken from the is_on_record home link
 * (admin_cert_home). It renders nothing at all for a seat outside the five roles. There is no write path here, and the
 * old administrator_name / administrator_contact text on the facility is not read, changed or replaced.
 */
export function AdministratorOnRecordLine({ facilityId }) {
  const { allowed, byFacility } = useAdministratorOnRecord();
  if (!allowed) return null;
  const label = onRecordLabel(byFacility[facilityId]);
  return (
    <div className="flex items-center gap-2.5 text-sm" data-testid="admin-on-record-line">
      <BadgeCheck className="w-4 h-4 text-muted-foreground shrink-0" />
      <span className="text-muted-foreground">Administrator on record:</span>
      <span>{label || "—"}</span>
    </div>
  );
}

/** Table cell content for the care-home list. */
export function AdministratorOnRecordCell({ facilityId }) {
  const { byFacility } = useAdministratorOnRecord();
  return <>{onRecordLabel(byFacility[facilityId]) || "—"}</>;
}
