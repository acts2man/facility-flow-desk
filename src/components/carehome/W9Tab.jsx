import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";

// W-9: this home's W-9 form(s). A W-9 shows a tax ID, so it is stored as a facility_document of the private
// entity_type 'company_filing' (document_type 'w9'), the same table, storage folder and gate as Company Filings:
// can_use_facility_ops_records() seats only, enforced by the database.
// Homes of one company: this home's own W-9 is on top (upload here); below it, the W-9s uploaded on the company's
// other homes are shown read-only, so a W-9 filed once for the company is visible on every one of its homes.
export const W9_DOCUMENT_TYPES = ["w9"];

export default function W9Tab({ careHome }) {
  const facilityId = careHome?.facility_id || null;
  const { data: siblings = [] } = useQuery({
    queryKey: ["w9-company-homes", facilityId],
    enabled: !!facilityId,
    queryFn: async () => {
      const me = (await base44.entities.Facility.filter({ id: facilityId }))[0];
      if (!me?.llc_id) return [];
      const rows = await base44.entities.Facility.filter({ llc_id: me.llc_id });
      return (rows || []).filter(f => f.id !== facilityId);
    },
  });
  if (!facilityId) {
    return <p className="text-sm text-muted-foreground py-6 text-center">This home is not linked to a facility.</p>;
  }
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Upload this home&apos;s W-9 here. It shows a tax ID, so only accounting and leadership can open this tab.
      </p>
      <FacilityDocuments
        facilityId={facilityId}
        entityType="company_filing"
        documentTypes={W9_DOCUMENT_TYPES}
        onlyTypes={W9_DOCUMENT_TYPES}
        title="W-9"
        emptyText="No W-9 uploaded for this home yet."
      />
      {siblings.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          <p className="text-xs text-muted-foreground">
            Same company, other homes. View only; upload or delete these on that home.
          </p>
          {siblings.map(f => (
            <FacilityDocuments
              key={f.id}
              facilityId={f.id}
              entityType="company_filing"
              documentTypes={W9_DOCUMENT_TYPES}
              onlyTypes={W9_DOCUMENT_TYPES}
              readOnly
              title={`W-9 on ${f.home_number ? `Home #${f.home_number} ` : ""}${(f.name || "").replace(/^#\d+\s*/, "").trim()}`}
              emptyText="None uploaded."
            />
          ))}
        </div>
      )}
    </div>
  );
}
