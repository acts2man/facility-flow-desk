import React, { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download } from "lucide-react";
import { safeFormat, exportToCSV, formatCurrency } from "@/lib/financeUtils";
import { useRevenueAtRisk, summarizeBuckets } from "@/hooks/useRevenueAtRisk";
import { buildScopedLLCCodes, scopedLLCLabel, buildScopeCaption } from "@/lib/reportScope";
import { residentSearchText } from "@/lib/residentName";

const REASON_LABELS = {
  expired: "Expired",
  "missing primary": "Missing primary",
  "verification needed": "Verification needed",
};

// Money cell — renders an estimate or an em-dash when unknown.
function money(v) {
  return v != null ? formatCurrency(v) : <span className="text-muted-foreground">—</span>;
}

/**
 * Lost Income / Revenue at Risk report. Reads the three buckets from
 * useRevenueAtRisk(), then applies this report's LLC/facility/resident/search
 * scope (same pattern as ResidentsByPayerType) and recomputes headline figures
 * from the scoped rows. Read-only; all dollar figures are estimates.
 */
export default function RevenueAtRisk({ residents, scopeLLCIds, allLLCs = [], asOf, search, facilityId, residentId, facilities = [] }) {
  const { recupGap, insuranceLapse, charityForgone } = useRevenueAtRisk();

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  // Residents store llc_id as the LLC code string ("LLC-0001"). null = no filtering.
  const scopedLLCCodes = useMemo(() => buildScopedLLCCodes(scopeLLCIds, allLLCs), [scopeLLCIds, allLLCs]);

  const scopeCaption = buildScopeCaption({
    llcLabel: scopedLLCLabel(scopedLLCCodes, allLLCs),
    homeName: facilityId ? facilityMap[facilityId]?.name : null,
    asOf,
  });

  // The set of resident IDs that pass this report's scope/search filter.
  const allowedIds = useMemo(() => {
    let result = residents.filter(r => {
      if (residentId && r.id !== residentId) return false;
      if (scopedLLCCodes && !scopedLLCCodes.has(r.llc_id)) return false;
      if (facilityId && r.assigned_facility_id !== facilityId) return false;
      return true;
    });
    if (search) {
      const q = search.toLowerCase();
      result = result.filter(r => residentSearchText(r).includes(q));
    }
    return new Set(result.map(r => r.id));
  }, [residents, scopedLLCCodes, facilityId, residentId, search]);

  const inScope = (row) => allowedIds.has(row.resident?.id);
  const recup    = useMemo(() => recupGap.filter(inScope),       [recupGap, allowedIds]);
  const lapse    = useMemo(() => insuranceLapse.filter(inScope), [insuranceLapse, allowedIds]);
  const charity  = useMemo(() => charityForgone.filter(inScope), [charityForgone, allowedIds]);

  const summary = useMemo(() => summarizeBuckets(recup, lapse, charity), [recup, lapse, charity]);

  const residentName = (r) => (r ? `${r.first_name} ${r.last_name}` : "—");
  const facilityName = (r) => facilityMap[r?.assigned_facility_id]?.name || "—";

  const handleExport = () => {
    const rows = [
      ...recup.map(r => ({
        bucket: "Recup → LT gap", resident: residentName(r.resident), facility: facilityName(r.resident),
        payer: "", reason: "", gap_days: r.gap_days, day90: r.day90, expiration: "",
        rate_source: r.rate_source, monthly_at_risk_est: r.monthly_at_risk ?? "",
        cumulative_lost_est: r.cumulative_lost ?? "", setup_complete: "", subsidy_value_est: "",
      })),
      ...lapse.map(r => ({
        bucket: "Insurance lapsed", resident: residentName(r.resident), facility: facilityName(r.resident),
        payer: r.payer, reason: REASON_LABELS[r.reason] || r.reason, gap_days: "", day90: "",
        expiration: r.expiration_date || "", rate_source: "", monthly_at_risk_est: r.monthly_at_risk ?? "",
        cumulative_lost_est: "", setup_complete: "", subsidy_value_est: "",
      })),
      ...charity.map(r => ({
        bucket: "Charity / $0", resident: residentName(r.resident), facility: facilityName(r.resident),
        payer: r.payer, reason: "", gap_days: "", day90: "", expiration: "", rate_source: "",
        monthly_at_risk_est: "", cumulative_lost_est: "",
        setup_complete: r.pending_setup ? "No" : "Yes", subsidy_value_est: r.subsidy_value ?? "",
      })),
    ];
    exportToCSV(rows, "revenue_at_risk.csv");
  };

  return (
    <div className="p-4">
      {/* Headline */}
      <div className="flex flex-wrap items-stretch gap-3 mb-4">
        <div className="border rounded-lg px-4 py-3 bg-card">
          <p className="text-xs text-muted-foreground">Recoverable at risk (est.)</p>
          <p className="text-2xl font-bold text-red-600">{formatCurrency(summary.recoverable_monthly_at_risk)}<span className="text-sm font-normal text-muted-foreground">/mo</span></p>
        </div>
        <div className="border rounded-lg px-4 py-3 bg-card">
          <p className="text-xs text-muted-foreground">Charity / subsidy forgone (est.)</p>
          <p className="text-2xl font-bold text-purple-600">{formatCurrency(summary.forgone_subsidy_monthly)}<span className="text-sm font-normal text-muted-foreground">/mo</span></p>
        </div>
        <div className="ml-auto flex items-center">
          <Button size="sm" variant="outline" onClick={handleExport}>
            <Download className="w-3.5 h-3.5 mr-1" />CSV
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground mb-3">{scopeCaption}</p>

      {/* Count chips */}
      <div className="flex flex-wrap gap-2 mb-6">
        <Badge variant="outline" className="text-xs bg-card">Recup → LT gap · {summary.counts.recup_gap}</Badge>
        <Badge variant="outline" className="text-xs bg-card">Insurance lapsed · {summary.counts.insurance_lapse}</Badge>
        <Badge variant="outline" className="text-xs bg-card">Charity / $0 · {summary.counts.charity}{summary.counts.charity_pending_setup ? ` (${summary.counts.charity_pending_setup} pending setup)` : ""}</Badge>
      </div>

      {/* Bucket 1 — Recup → LT gap */}
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Recup → Long-Term gap <span className="font-normal normal-case">(recoverable)</span></p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Resident</TableHead>
              <TableHead>Facility</TableHead>
              <TableHead className="text-right">Gap Days</TableHead>
              <TableHead>Day 90</TableHead>
              <TableHead className="text-right">Monthly at Risk (est.)</TableHead>
              <TableHead className="text-right">Cumulative Lost (est.)</TableHead>
              <TableHead>Rate Source</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {recup.length === 0 ? (
              <TableRow><TableCell colSpan={7} className="text-center text-sm text-muted-foreground py-6">No residents past Day 90 without Long-Term coverage.</TableCell></TableRow>
            ) : recup.map((r, i) => (
              <TableRow key={`${r.resident.id}-${i}`}>
                <TableCell className="font-medium text-xs text-primary"><a href={`/residents/${r.resident.id}`}>{residentName(r.resident)}</a></TableCell>
                <TableCell className="text-xs text-muted-foreground">{facilityName(r.resident)}</TableCell>
                <TableCell className="text-right text-xs font-mono">{r.gap_days}</TableCell>
                <TableCell className="text-xs">{safeFormat(r.day90)}</TableCell>
                <TableCell className="text-right text-xs font-mono">{money(r.monthly_at_risk)}</TableCell>
                <TableCell className="text-right text-xs font-mono font-semibold text-red-600">{money(r.cumulative_lost)}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{r.rate_source}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Bucket 2 — Insurance lapsed */}
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Insurance lapsed / coverage out <span className="font-normal normal-case">(recoverable)</span></p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Resident</TableHead>
              <TableHead>Facility</TableHead>
              <TableHead>Payer</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Expiration</TableHead>
              <TableHead className="text-right">Monthly at Risk (est.)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lapse.length === 0 ? (
              <TableRow><TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-6">No insurance-backed residents with coverage gaps.</TableCell></TableRow>
            ) : lapse.map((r, i) => (
              <TableRow key={`${r.resident.id}-${i}`}>
                <TableCell className="font-medium text-xs text-primary"><a href={`/residents/${r.resident.id}`}>{residentName(r.resident)}</a></TableCell>
                <TableCell className="text-xs text-muted-foreground">{facilityName(r.resident)}</TableCell>
                <TableCell className="text-xs">{r.payer}</TableCell>
                <TableCell className="text-xs">
                  <Badge variant="outline" className={`text-xs ${r.reason === "expired" ? "bg-red-50 text-red-700 border-red-200" : r.reason === "missing primary" ? "bg-orange-50 text-orange-700 border-orange-200" : "bg-amber-50 text-amber-700 border-amber-200"}`}>
                    {REASON_LABELS[r.reason] || r.reason}
                  </Badge>
                </TableCell>
                <TableCell className="text-xs">{r.expiration_date ? safeFormat(r.expiration_date) : "—"}</TableCell>
                <TableCell className="text-right text-xs font-mono">{money(r.monthly_at_risk)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Bucket 3 — Charity / $0 */}
      <div className="mb-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Charity / $0 <span className="font-normal normal-case">(forgone subsidy — not counted as recoverable)</span></p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Resident</TableHead>
              <TableHead>Facility</TableHead>
              <TableHead>Payer</TableHead>
              <TableHead>Setup Complete</TableHead>
              <TableHead className="text-right">Subsidy Value (est.)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {charity.length === 0 ? (
              <TableRow><TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-6">No active charity / $0 profiles.</TableCell></TableRow>
            ) : charity.map((r, i) => (
              <TableRow key={`${r.resident.id}-${i}`}>
                <TableCell className="font-medium text-xs text-primary"><a href={`/residents/${r.resident.id}`}>{residentName(r.resident)}</a></TableCell>
                <TableCell className="text-xs text-muted-foreground">{facilityName(r.resident)}</TableCell>
                <TableCell className="text-xs">{r.payer}</TableCell>
                <TableCell className="text-xs">{r.pending_setup ? <span className="text-amber-600 font-medium">No</span> : "Yes"}</TableCell>
                <TableCell className="text-right text-xs font-mono">{money(r.subsidy_value)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
