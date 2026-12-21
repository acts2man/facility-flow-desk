import React from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import CareHomeTaskList from "@/components/carehome/CareHomeTaskList";
import { useAuth } from "@/lib/AuthContext";
import { canViewFacilityOpsRecords } from "@/lib/permissions";
import OverseerRepairsReadOnly from "@/components/carehome/OverseerRepairsReadOnly";
import MaintenanceLogTab from "@/components/carehome/operations/MaintenanceLogTab";

// Maintenance: the home's open repairs from walkthroughs (walkthrough tasks that went to Maintenance; resident-file, caregiver-list
// and other walkthrough follow-ups stay with the overseer and are not listed), hand-made maintenance requests, and the
// maintenance log (facility_maintenance, the same log as Operations -> Maintenance). It used to read the retired
// ComplianceTask table and old care_home_file photos and always showed nothing.
export default function MaintenanceTab({ careHome }) {
  const { functionalRole } = useAuth();
  const facilityId = careHome?.facility_id || null;
  // The maintenance log is limited by role in the database (see canViewFacilityOpsRecords); other seats keep the repairs list.
  const showLog = canViewFacilityOpsRecords(functionalRole);
  // The Administrator Overseer sees a read-only list of her home's repairs (status, who is on it, the latest message).
  if (functionalRole === "home_overseer") {
    return <div className="space-y-6"><OverseerRepairsReadOnly facilityId={facilityId} /></div>;
  }
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-2 pt-4 px-4">
          <CardTitle className="text-sm">Repairs and maintenance requests</CardTitle>
        </CardHeader>
        <CardContent className="px-4 pb-4">
          <CareHomeTaskList
            careHome={careHome}
            taskTypes={["walkthrough_item", "maintenance_request"]}
            repairsOnly
            defaultFilter="open"
            emptyText="No repairs match this filter."
          />
        </CardContent>
      </Card>
      {facilityId && showLog && (
        <Card>
          <CardHeader className="pb-2 pt-4 px-4">
            <CardTitle className="text-sm">Maintenance log</CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <MaintenanceLogTab facilityId={facilityId} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
