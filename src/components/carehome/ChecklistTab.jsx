import React from "react";
import CareHomeTaskList from "@/components/carehome/CareHomeTaskList";

// Every task for this home, grouped by kind. See src/lib/careHomeTasks.js.
export default function ChecklistTab({ careHome }) {
  return <CareHomeTaskList careHome={careHome} grouped defaultFilter="all" emptyText="No tasks for this home match this filter." />;
}
