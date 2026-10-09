import React from "react";
import PageHeader from "@/components/PageHeader";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";
import MyFollowUpsWidget from "@/components/dashboard/MyFollowUpsWidget";
import MyHomesCard from "@/components/dashboard/MyHomesCard";

/**
 * Team Lead (functional role `compliance_manager`) dashboard.
 *
 * Team Leads used to land on ExecutiveDirectorDashboard — an error: it showed
 * company-wide occupancy, revenue and MasterCare dollars, and linked to the
 * Executive Overview. This dashboard is deliberately small: their own tasks,
 * their own follow-ups, and the My Homes switcher (MY_HOMES_ROLES already
 * includes compliance_manager). Nothing executive or financial.
 */
export default function TeamLeadDashboard() {
  return (
    <div>
      <PageHeader title="Team Lead Dashboard" description="Your tasks, follow-ups and homes" />
      <TaskDashboardCards />
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">My Follow-ups</h2>
      <div className="mb-8 grid grid-cols-1 lg:grid-cols-2 gap-4">
        <MyFollowUpsWidget />
      </div>
      <MyHomesCard />
    </div>
  );
}
