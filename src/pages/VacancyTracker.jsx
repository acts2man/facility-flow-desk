import React from "react";
import { useSearchParams } from "react-router-dom";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import Occupancy from "@/pages/Occupancy";
import BedLease from "@/pages/BedLease";
import Pipeline from "@/pages/Pipeline";
import ResidentSnapshot from "@/components/vacancy/ResidentSnapshot";
import "@/pages/vacancyTracker.css";

/**
 * Vacancy Tracker
 *
 * Shell that unifies the existing occupancy / bed-lease / lead views under one
 * page with four URL-synced sub-tabs, plus a placeholder for the upcoming
 * Resident Snapshot. Tab state is synced to the ?tab= query param following the
 * FinanceCollections.jsx pattern so the sidebar can deep-link to a sub-tab and
 * isItemActive() (navConfig.js) lights the nav correctly.
 *
 * The shell is intentionally minimal — just the tab bar. Each mounted page
 * renders its own PageHeader, so we do NOT add a header here (avoids doubling).
 *
 * Query-param note: Occupancy, BedLease and Pipeline read NO search/route
 * params of their own, so mounting them under our ?tab= causes no collision.
 */
const TABS = ["business", "snapshot", "bed-lease", "leads"];

export default function VacancyTracker() {
  // Tab state synced to the ?tab= query param. "business" is the default and
  // carries no ?tab= (mirrors FinanceCollections' worklist default).
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = TABS.includes(searchParams.get("tab")) ? searchParams.get("tab") : "business";
  const setActiveTab = (val) => {
    const next = new URLSearchParams(searchParams);
    if (val === "business") next.delete("tab");
    else next.set("tab", val);
    setSearchParams(next, { replace: true });
  };

  return (
    <div>
      <Tabs value={activeTab} onValueChange={setActiveTab} className="mb-4">
        <TabsList>
          <TabsTrigger value="business">Business Vacancy Tracker</TabsTrigger>
          <TabsTrigger value="snapshot">Resident Snapshot</TabsTrigger>
          <TabsTrigger value="bed-lease">Bed Lease</TabsTrigger>
          <TabsTrigger value="leads">Lead Tracker</TabsTrigger>
        </TabsList>
      </Tabs>

      {activeTab === "business" && <Occupancy />}
      {activeTab === "snapshot" && <ResidentSnapshot />}
      {activeTab === "bed-lease" && <BedLease />}
      {activeTab === "leads" && <Pipeline />}
    </div>
  );
}
