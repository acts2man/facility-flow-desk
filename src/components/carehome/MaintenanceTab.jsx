import React from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import CareHomeTaskList from "@/components/carehome/CareHomeTaskList";
import MaintenanceLogTab from "@/components/carehome/operations/MaintenanceLogTab";

// Maintenance: the home's open repair tasks from walkthroughs (live `task` rows, type walkthrough_item) and the
// maintenance log (facility_maintenance, the same log as Operations -> Maintenance). It used to read the retired
// ComplianceTask table and old care_home_file photos and always showed nothing.
export default function MaintenanceTab({ careHome }) {
  const facilityId = careHome?.facility_id || null;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-2 pt-4 px-4">
          <CardTitle className="text-sm">Repairs from walkthroughs</CardTitle>
        </CardHeader>
        <CardContent className="px-4 pb-4">
          <CareHomeTaskList
            careHome={careHome}
            taskTypes={["walkthrough_item"]}
            defaultFilter="open"
            emptyText="No walkthrough repairs match this filter."
          />
        </CardContent>
      </Card>
      {facilityId && (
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
