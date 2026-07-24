import React from "react";
import PageHeader from "@/components/PageHeader";
import MyFollowUpsWidget from "@/components/dashboard/MyFollowUpsWidget";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";

/**
 * Minimal Office Manager dashboard. Office Manager previously had no dedicated
 * dashboard component (fell through to the generic Operations Command Center).
 * This shell surfaces the My Follow-ups widget for the role; richer panels can be
 * added later.
 */
export default function OfficeManagerDashboard() {
  return (
    <div>
      <PageHeader title="Office Manager Dashboard" description="Your follow-ups and day-to-day tasks" />
      <TaskDashboardCards />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <MyFollowUpsWidget showTransfers={true} />
      </div>
    </div>
  );
}
