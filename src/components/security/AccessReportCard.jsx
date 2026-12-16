import React, { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Download, Users } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { fetchAccessReport, summarizeAccessReport, accessReportCsv } from "@/lib/securityAccessReport";

function downloadCsv(filename, csv) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function fmt(ts) {
  if (!ts) return "never";
  return new Date(ts).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" });
}

// "Who has access right now": the evidence an access review starts from. Read-only.
export default function AccessReportCard() {
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      setReport(await fetchAccessReport());
    } catch (e) {
      setError(e?.message || "Could not load the access report.");
    } finally {
      setLoading(false);
    }
  };

  const summary = report ? summarizeAccessReport(report) : null;
  const active = report ? report.logins.filter((l) => l.is_active) : [];

  return (
    <Card className="mb-6">
      <CardContent className="pt-6 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <p className="font-semibold flex items-center gap-2"><Users className="w-4 h-4" /> Who has access right now</p>
            <p className="text-sm text-muted-foreground">
              Every login with its role, two-step sign-in and last sign-in, plus the database roles that skip row security.
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={load} disabled={loading}>{loading ? "Loading…" : report ? "Refresh" : "Load access report"}</Button>
            {report && (
              <Button variant="outline" className="gap-2"
                onClick={() => downloadCsv(`access-report-${todayLA()}.csv`, accessReportCsv(report))}>
                <Download className="w-4 h-4" /> CSV
              </Button>
            )}
          </div>
        </div>
        {error && <p className="text-sm text-red-700">{error}</p>}
        {summary && (
          <>
            <div className="flex gap-2 flex-wrap text-sm">
              <Badge className="bg-slate-100 text-slate-800">{summary.active} active logins</Badge>
              <Badge className="bg-violet-100 text-violet-800">{summary.elevated} with elevated access</Badge>
              <Badge className={summary.activeWithoutTwoStep ? "bg-red-100 text-red-800" : "bg-emerald-100 text-emerald-800"}>
                {summary.activeWithoutTwoStep} active without two-step sign-in
              </Badge>
              <Badge className={summary.inactiveNotBanned ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}>
                {summary.inactiveNotBanned} deactivated but sign-in not locked
              </Badge>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-muted-foreground border-b">
                    <th className="py-1 pr-3">Login</th><th className="pr-3">Role</th><th className="pr-3">Elevated</th>
                    <th className="pr-3">Two-step</th><th className="pr-3">Last sign-in</th>
                  </tr>
                </thead>
                <tbody>
                  {active.map((l) => (
                    <tr key={l.user_id} className="border-b last:border-0">
                      <td className="py-1 pr-3">{l.name || l.email}<div className="text-xs text-muted-foreground">{l.email}</div></td>
                      <td className="pr-3">{l.functional_role || l.platform_role || "—"}</td>
                      <td className="pr-3">{l.elevated ? "Yes" : "No"}</td>
                      <td className="pr-3">{l.two_step_enrolled ? "Yes" : <span className="text-red-700">No</span>}</td>
                      <td className="pr-3">{fmt(l.last_sign_in_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">
              Database roles that skip row security: {report.databaseRoles.map((r) => r.role).join(", ") || "none"}.
              Who holds the service key and dashboard access is managed in Supabase and is not visible here.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
