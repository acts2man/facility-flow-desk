import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Download, Loader2 } from "lucide-react";
import { exportCSV } from "@/lib/reportExporters";
import { getLic501Report } from "@/lib/staffOnboardingApi";

// LIC 501 (Personnel Record): active staff with no LIC 501 on file. Read only; every rule is in
// public.staff_lic501_report(). Ticked on the staff profile's Onboarding and training card.
export default function Lic501Report() {
  const q = useQuery({ queryKey: ["lic501-report"], queryFn: async () => {
    const r = await getLic501Report();
    if (!r.ok) throw new Error(r.error);
    return r.data || [];
  }, retry: false });
  if (q.isLoading) return <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>;
  if (q.isError) return <p className="text-sm text-red-700">{q.error.message}</p>;
  const rows = q.data;
  const toCsv = () => exportCSV({
    filename: "lic501-missing", headers: ["Name", "Role", "Last shift"],
    rows: rows.map((r) => [r.name, r.role || "", r.last_shift || ""]),
  });
  return (
    <Card data-testid="lic501-report">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">Active staff with no LIC 501 on file ({rows.length})</CardTitle>
        <Button size="sm" variant="outline" disabled={!rows.length} onClick={toCsv}>
          <Download className="w-4 h-4 mr-1" /> CSV
        </Button>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">Everyone active has a LIC 501 on file.</p> : (
          <table className="min-w-full text-sm">
            <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 pr-3">Name</th><th className="pr-3">Role</th><th>Last shift</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.staff_id} className="border-t"><td className="py-1 pr-3">{r.name}</td><td className="pr-3">{r.role}</td><td>{r.last_shift || "never scheduled"}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
