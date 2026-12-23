import React from "react";
import CareHomeTaskList from "@/components/carehome/CareHomeTaskList";

// This home's open tasks, oldest due date first. See src/lib/careHomeTasks.js.
export default function ToDoTab({ careHome }) {
  return <CareHomeTaskList careHome={careHome} defaultFilter="open" emptyText="Nothing open for this home." />;
}
