import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Download, Loader2 } from "lucide-react";
import { exportCSV, exportXLSX } from "@/lib/reportExporters";
import { getSbaMissingReport } from "@/lib/sbaReportApi";
import { TIER_LABEL, VERDICT_LABEL, filterSbaRows, sortSbaRows } from "@/lib/sbaReport";

// Residents missing an SBA. Read only; every rule is in public.sba_missing_report().
// The CRM does not store an SBA's rate, dates or home as fields (only the PDF), so the billing flags
// are comparisons worth a look, never a finding that a profile is wrong.
const sel = "border rounded px-2 py-1 text-sm bg-background";

export default function SbaMissingReport() {
  const [f, setF] = useState({ view: "missing", tier: "", verdict: "", outOfDate: false, flagged: false, home: "", llc: "", q: "" });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const q = useQuery({ queryKey: ["sba-missing-report"], queryFn: async () => {
    const r = await getSbaMissingReport();
    if (!r.ok) throw new Error(r.error);
    return r.data;
  }, retry: false });
  const all = q.data || [];
  const homes = useMemo(() => [...new Set(all.map((r) => r.home_number).filter(Boolean))].sort((a, b) => Number(a) - Number(b)), [all]);
  const llcs = useMemo(() => [...new Set(all.map((r) => r.llc_name).filter(Boolean))].sort(), [all]);
  const rows = useMemo(() => sortSbaRows(filterSbaRows(all, f)), [all, f]);
  if (q.isLoading) return <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>;
  if (q.isError) return <p className="text-sm text-red-700">{q.error.message}</p>;

  const headers = ["Resident", "Home", "LLC", "Payer", "Group", "SBAs on file", "Newest SBA", "File check", "Other files", "May be out of date", "Billing worth checking"];
  const body = rows.map((r) => [
    r.resident_name, r.home_number ? `#${r.home_number} ${r.home_name || ""}`.trim() : "", r.llc_name || "", r.payer || "",
    TIER_LABEL[r.tier] || r.tier, r.sba_count, r.last_sba_date || "", VERDICT_LABEL[r.file_verdict] || "",
    r.other_files || "", r.out_of_date_reason || "", r.profile_flags || "",
  ]);
  const missingCount = all.filter((r) => r.sba_count === 0 && r.tier !== "not_expected").length;

  return (
    <Card data-testid="sba-missing-report">
      <CardHeader className="space-y-2">
        <div className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">Active residents and their SBA ({rows.length} shown; {missingCount} missing where one is expected)</CardTitle>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={!rows.length} onClick={() => exportCSV({ filename: "residents-sba", headers, rows: body })}>
              <Download className="w-4 h-4 mr-1" /> CSV
            </Button>
            <Button size="sm" variant="outline" disabled={!rows.length} onClick={() => exportXLSX({ filename: "residents-sba", headers, rows: body })}>
              <Download className="w-4 h-4 mr-1" /> Excel
            </Button>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          The CRM does not store an SBA's rate, dates or home as fields, only the PDF. So the billing and "may be out of date" columns are comparisons worth a look, not a finding that a billing profile is wrong.
        </p>
        <div className="flex flex-wrap gap-2 items-center">
          <select aria-label="View" className={sel} value={f.view} onChange={(e) => set("view", e.target.value)}>
            <option value="missing">Missing an SBA (expected)</option>
            <option value="has_sba">Has an SBA</option>
            <option value="not_expected">Private pay / none expected</option>
            <option value="all">Everyone</option>
          </select>
          <select aria-label="Payer group" className={sel} value={f.tier} onChange={(e) => set("tier", e.target.value)}>
            <option value="">All payer groups</option>
            {Object.entries(TIER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select aria-label="File check" className={sel} value={f.verdict} onChange={(e) => set("verdict", e.target.value)}>
            <option value="">Any file check</option>
            {Object.entries(VERDICT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select aria-label="Home" className={sel} value={f.home} onChange={(e) => set("home", e.target.value)}>
            <option value="">All homes</option>
            {homes.map((h) => <option key={h} value={h}>#{h}</option>)}
          </select>
          <select aria-label="LLC" className={sel} value={f.llc} onChange={(e) => set("llc", e.target.value)}>
            <option value="">All LLCs</option>
            {llcs.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
          <label className="text-sm flex items-center gap-1"><input type="checkbox" checked={f.outOfDate} onChange={(e) => set("outOfDate", e.target.checked)} /> May be out of date</label>
          <label className="text-sm flex items-center gap-1"><input type="checkbox" checked={f.flagged} onChange={(e) => set("flagged", e.target.checked)} /> Billing worth checking</label>
          <Input className="w-48 h-8" placeholder="Search name or payer" value={f.q} onChange={(e) => set("q", e.target.value)} />
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">No residents match these filters.</p> : (
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-3">Resident</th><th className="pr-3">Home</th><th className="pr-3">LLC</th><th className="pr-3">Payer</th>
                <th className="pr-3">SBAs</th><th className="pr-3">Newest</th><th className="pr-3">File check</th><th>Worth checking</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.resident_id} className="border-t align-top">
                  <td className="py-1 pr-3 whitespace-nowrap">{r.resident_name}</td>
                  <td className="pr-3 whitespace-nowrap">{r.home_number ? `#${r.home_number} ${r.home_name || ""}` : "No home"}</td>
                  <td className="pr-3">{r.llc_name}</td>
                  <td className="pr-3">{r.payer || "No payer"}</td>
                  <td className="pr-3">{r.sba_count}</td>
                  <td className="pr-3 whitespace-nowrap">{r.last_sba_date || ""}</td>
                  <td className="pr-3">
                    {VERDICT_LABEL[r.file_verdict] || ""}
                    {r.other_files ? <div className="text-xs text-muted-foreground">{r.other_files}</div> : null}
                  </td>
                  <td>
                    {r.out_of_date_reason ? <div className="text-amber-800">{r.out_of_date_reason}</div> : null}
                    {r.profile_flags ? <div className="text-amber-800">{r.profile_flags}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
