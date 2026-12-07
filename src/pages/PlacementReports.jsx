import React, { useState } from "react";
import { useAuth } from "@/lib/AuthContext";
import AgentMetrics from "@/pages/AgentMetrics";
import FormerResidentsReport from "@/components/placementReports/FormerResidentsReport";
import OverseerAccountabilityReport from "@/components/placementReports/OverseerAccountabilityReport";
import PlacementReportTypeSelector from "@/components/placementReports/PlacementReportTypeSelector";
import { allowedPlacementReports, resolvePlacementReport, DEFAULT_PLACEMENT_REPORT } from "@/lib/placementReports";

// Placement Reports (/agent-metrics): a report picker. "Agent Performance" is
// the original page, rendered unchanged; "Former Residents" is the read-only
// discharged-residents report. The choice is kept in ?report= like Financial
// Reports.
export default function PlacementReports() {
  const { functionalRole, additionalRoles, tabAccess, user } = useAuth();
  const auth = { functionalRole, platformRole: user?.role, additionalRoles, tabAccess };
  const reports = allowedPlacementReports(auth);

  const [reportType, setReportType] = useState(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("report");
    return resolvePlacementReport(fromUrl || DEFAULT_PLACEMENT_REPORT, auth);
  });

  const choose = (id) => {
    setReportType(id);
    const p = new URLSearchParams(window.location.search);
    p.set("report", id);
    window.history.replaceState(null, "", `${window.location.pathname}?${p.toString()}`);
  };

  const active = reports.find(r => r.id === reportType);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-200 pb-4">
        <h1 className="text-lg font-semibold text-gray-700">Placement Reports</h1>
        <PlacementReportTypeSelector value={active?.id} onChange={choose} reports={reports} />
      </div>

      {!active && <p className="text-sm text-gray-500">You don't have access to any placement report.</p>}
      {active?.id === "agent_performance" && <AgentMetrics />}
      {active?.id === "former_residents" && <FormerResidentsReport />}
      {active?.id === "overseer_accountability" && <OverseerAccountabilityReport />}
    </div>
  );
}
