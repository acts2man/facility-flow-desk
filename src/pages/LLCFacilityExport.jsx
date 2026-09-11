import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import { Download, Building2, RefreshCw, CheckCircle2, AlertTriangle } from "lucide-react";

function downloadCSV(rows) {
  const COLS = [
    "llc_display_name",
    "llc_legal_name",
    "llc_id",
    "facility_name",
    "home_number",
    "facility_id",
    "facility_address",
    "care_home_license_number",
    "facility_active",
  ];

  const escape = (val) => {
    if (val == null) return "";
    const s = String(val).replace(/"/g, '""');
    return /[",\n\r]/.test(s) ? `"${s}"` : s;
  };

  const lines = [
    COLS.join(","),
    ...rows.map((r) => COLS.map((c) => escape(r[c])).join(",")),
  ];

  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "SAC_LLC_Facility_Mapping.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export default function LLCFacilityExport() {
  const [exported, setExported] = useState(false);

  const { data: llcs = [], isLoading: loadingLLCs } = useQuery({
    queryKey: ["llc-export-all"],
    queryFn: () => base44.entities.LLC.list("name", 500),
  });

  const { data: facilities = [], isLoading: loadingFacilities } = useQuery({
    queryKey: ["facility-export-all"],
    queryFn: () => listAll("Facility", "home_number"),
  });

  const loading = loadingLLCs || loadingFacilities;

  // Build LLC lookup keyed on the LLC CODE (llc_id, e.g. "LLC-0001"). Live
  // facilities link via Facility.llc_id, which is the code — NOT the LLC system
  // UUID. (Keying on l.id would leave every facility unmatched -> "Unknown LLC".)
  const llcByCode = useMemo(
    () => Object.fromEntries(llcs.filter((l) => l.llc_id).map((l) => [l.llc_id, l])),
    [llcs]
  );

  // Filter and build rows
  const rows = useMemo(() => {
    return facilities
      .filter((f) => {
        if (f.status === "inactive") return false;
        return true;
      })
      .map((f) => {
        const llc = llcByCode[f.llc_id] || {};
        // home_number: strip any leading "#" if present
        const homeNum = (f.home_number || "").replace(/^#/, "").trim();
        // facility name: strip the UI-only "#NN " prefix for a clean export name
        const cleanName = (f.name || "").replace(/^#\d+\s*/, "").trim();
        return {
          llc_display_name: llc.name || "",
          llc_legal_name: llc.name || "",
          llc_id: llc.llc_id || f.llc_id || "",
          facility_name: cleanName,
          home_number: homeNum,
          facility_id: f.id || "",
          facility_address: f.address || "",
          care_home_license_number: f.care_home_license_number || "",
          facility_active: "TRUE",
        };
      })
      .sort((a, b) => {
        const llcCmp = a.llc_display_name.localeCompare(b.llc_display_name);
        if (llcCmp !== 0) return llcCmp;
        // numeric sort on home_number
        const na = parseInt(a.home_number, 10);
        const nb = parseInt(b.home_number, 10);
        if (!isNaN(na) && !isNaN(nb)) return na - nb;
        return (a.home_number || "").localeCompare(b.home_number || "");
      });
  }, [facilities, llcByCode]);

  const handleExport = () => {
    downloadCSV(rows);
    setExported(true);
  };

  // Group for preview table
  const byLLC = useMemo(() => {
    const map = {};
    rows.forEach((r) => {
      const key = r.llc_display_name || "Unknown LLC";
      if (!map[key]) map[key] = [];
      map[key].push(r);
    });
    return map;
  }, [rows]);

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <PageHeader
        title="LLC ↔ Facility Mapping Export"
        description="Exports SAC_LLC_Facility_Mapping.csv — all active facilities with their parent LLC, home number, address, and license number."
      >
        <Button
          onClick={handleExport}
          disabled={loading || rows.length === 0}
          className="gap-2"
          size="lg"
        >
          <Download className="w-4 h-4" />
          Download SAC_LLC_Facility_Mapping.csv
        </Button>
      </PageHeader>

      {loading ? (
        <Card>
          <CardContent className="py-16 flex flex-col items-center gap-3">
            <RefreshCw className="w-8 h-8 animate-spin text-muted-foreground" />
            <p className="text-sm text-muted-foreground">Loading facilities and LLCs…</p>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Summary strip */}
          <div className="grid grid-cols-3 gap-4">
            <Card>
              <CardContent className="py-5 text-center">
                <p className="text-3xl font-bold text-foreground">{Object.keys(byLLC).length}</p>
                <p className="text-xs text-muted-foreground mt-1">LLCs</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-5 text-center">
                <p className="text-3xl font-bold text-foreground">{rows.length}</p>
                <p className="text-xs text-muted-foreground mt-1">Active Facilities</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-5 text-center">
                <p className={`text-3xl font-bold ${exported ? "text-emerald-600" : "text-muted-foreground"}`}>
                  {exported ? "✓ Downloaded" : "—"}
                </p>
                <p className="text-xs text-muted-foreground mt-1">Export Status</p>
              </CardContent>
            </Card>
          </div>

          {/* Preview by LLC */}
          <div className="space-y-4">
            {Object.entries(byLLC).map(([llcName, facs]) => (
              <Card key={llcName}>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Building2 className="w-4 h-4 text-primary" />
                    {llcName}
                    <Badge variant="secondary" className="ml-auto">{facs.length} facilit{facs.length === 1 ? "y" : "ies"}</Badge>
                  </CardTitle>
                  {facs[0]?.llc_id && (
                    <p className="text-xs font-mono text-muted-foreground">{facs[0].llc_id}</p>
                  )}
                </CardHeader>
                <CardContent className="pt-0">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b">
                          <th className="text-left py-2 pr-4 font-medium text-muted-foreground">Home #</th>
                          <th className="text-left py-2 pr-4 font-medium text-muted-foreground">Facility Name</th>
                          <th className="text-left py-2 pr-4 font-medium text-muted-foreground">Address</th>
                          <th className="text-left py-2 pr-4 font-medium text-muted-foreground">License #</th>
                          <th className="text-left py-2 font-medium text-muted-foreground">Active</th>
                        </tr>
                      </thead>
                      <tbody>
                        {facs.map((f, i) => (
                          <tr key={i} className="border-b last:border-0 hover:bg-muted/30">
                            <td className="py-2 pr-4 font-mono font-semibold">{f.home_number || "—"}</td>
                            <td className="py-2 pr-4 font-medium">{f.facility_name}</td>
                            <td className="py-2 pr-4 text-muted-foreground max-w-xs truncate">{f.facility_address || "—"}</td>
                            <td className="py-2 pr-4 font-mono text-muted-foreground">{f.care_home_license_number || "—"}</td>
                            <td className="py-2">
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                <CheckCircle2 className="w-3 h-3" /> TRUE
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            ))}

            {rows.length === 0 && (
              <Card>
                <CardContent className="py-12 flex flex-col items-center gap-3">
                  <AlertTriangle className="w-8 h-8 text-amber-500" />
                  <p className="text-sm text-muted-foreground">No active facilities found. Check that Facility records have status = active.</p>
                </CardContent>
              </Card>
            )}
          </div>
        </>
      )}
    </div>
  );
}