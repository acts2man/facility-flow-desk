import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/PageHeader";
import { mcInvoiceFilter, liveMcInvoices, sumMc, matchedMargin } from "@/lib/bedLeaseMastercare";

// USD formatter shared with BedLease / BedLeaseDetail.
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Collapse a date to a year*12+month integer, parsed from the YYYY-MM prefix to
// avoid timezone drift. Mirrors the helper on BedLeaseDetail.jsx.
function monthIndex(val) {
  const s = String(val ?? "");
  const m = /^(\d{4})-(\d{2})/.exec(s);
  if (m) return Number(m[1]) * 12 + (Number(m[2]) - 1);
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.getFullYear() * 12 + d.getMonth();
}
function formatMonth(idx) {
  if (idx == null) return "—";
  return new Date(Math.floor(idx / 12), idx % 12, 1)
    .toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

// Home-month cell status → color precedence: all paid → green, any payable →
// amber, otherwise (only pending_mc) → gray.
function cellStatus(obs) {
  if (obs.every(o => o.status === "paid")) return "paid";
  if (obs.some(o => o.status === "payable")) return "payable";
  return "pending";
}
const CELL_STYLE = {
  paid: "bg-emerald-50 text-emerald-800 border-emerald-200",
  payable: "bg-amber-50 text-amber-900 border-amber-200",
  pending: "bg-gray-100 text-gray-600 border-gray-200",
};

function SummaryCard({ label, value, color, subtitle }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground uppercase tracking-wide">{label}</p>
        <p className={`text-2xl font-bold mt-1 ${color || ""}`}>{value}</p>
        {subtitle && <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>}
      </CardContent>
    </Card>
  );
}

export default function BedLeasePayoutDashboard() {
  const navigate = useNavigate();

  // Every per-resident monthly payout obligation across all bed-lease homes.
  const { data: obligations = [], isLoading: loadingObligations } = useQuery({
    queryKey: ["bl-payout-dash-obligations"],
    queryFn: () => base44.entities.BedLeasePayoutObligation.list(),
  });

  // The bed-lease homes themselves (names + the facility_id that links them to
  // the Facility rows the obligations reference). Same source as BedLease.jsx.
  const { data: bedLeaseFacilities = [] } = useQuery({
    queryKey: ["bl-payout-dash-homes"],
    queryFn: () => base44.entities.BedLeaseFacility.list(),
  });

  // Facility rows — name fallback + name-match join when a bed-lease home has no
  // explicit facility_id link (mirrors BedLeaseDetail's fallback).
  const { data: facilities = [] } = useQuery({
    queryKey: ["bl-payout-dash-facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  // Real bed-lease MasterCare invoices (read-only): llc_id LLC-0013 + the two MC
  // payer aliases. Soft-deleted rows are dropped in JS (liveMcInvoices) because
  // COALESCE(is_soft_deleted, false) = false must keep NULLs, which a PostgREST
  // .neq filter would silently exclude. These back the MasterCare summary cards.
  const { data: mcInvoicesRaw = [] } = useQuery({
    queryKey: ["bl-payout-dash-mc-invoices"],
    queryFn: () => base44.entities.AccountingInvoice.filter(mcInvoiceFilter(), "-period_start", 5000),
  });
  const liveMcInvoicesRows = useMemo(() => liveMcInvoices(mcInvoicesRaw), [mcInvoicesRaw]);
  const mcTotals = useMemo(() => sumMc(liveMcInvoicesRows), [liveMcInvoicesRows]);

  const now = new Date();
  const currentMonthIdx = now.getFullYear() * 12 + now.getMonth();

  // Resolve an obligation's facility_id (a Facility.id) to the bed-lease home
  // that displays it: prefer the explicit facility_id link, fall back to a
  // name match, mirroring BedLeaseDetail.
  const homeForFacilityId = useMemo(() => {
    const byFacilityId = {};
    const byName = {};
    for (const blf of bedLeaseFacilities) {
      if (blf.facility_id) byFacilityId[blf.facility_id] = blf;
      if (blf.name) byName[blf.name] = blf;
    }
    const facilityById = {};
    for (const f of facilities) facilityById[f.id] = f;
    return (fid) => {
      const direct = byFacilityId[fid];
      if (direct) return { name: direct.name, navId: direct.id };
      const fac = facilityById[fid];
      const byNameMatch = fac ? byName[fac.name] : null;
      if (byNameMatch) return { name: byNameMatch.name, navId: byNameMatch.id };
      return { name: fac?.name || "Unknown home", navId: null };
    };
  }, [bedLeaseFacilities, facilities]);

  // ── Payout summary cards (service_month <= current month only) ────────────
  const summary = useMemo(() => {
    let stillOwe = 0;
    let readyNow = 0;
    let paidToDate = 0;

    for (const o of obligations) {
      const idx = monthIndex(o.service_month);
      if (idx == null || idx > currentMonthIdx) continue;
      const amt = Number(o.amount_owed) || 0;

      if (o.status === "paid") paidToDate += amt;
      else if (o.status === "payable") { readyNow += amt; stillOwe += amt; }
      else if (o.status === "pending_mc") stillOwe += amt;
    }
    return { stillOwe, readyNow, paidToDate };
  }, [obligations, currentMonthIdx]);

  // Matched MasterCare margin: INNER-join MC invoices and payout obligations on
  // (resident_id, month) so only months billed to MasterCare AND carrying a payout
  // count. This excludes R&B/PP residents (payout but no MC invoice) and payout
  // months MasterCare hasn't invoiced yet — the two distortions of the old
  // all-time subtraction.
  const matched = useMemo(
    () => matchedMargin(liveMcInvoicesRows, obligations),
    [liveMcInvoicesRows, obligations],
  );

  // ── Grid: one row per home, one column per month (earliest → current) ─────
  const grid = useMemo(() => {
    // Group obligations by home (via facility_id), keeping only months <= current.
    const homes = new Map(); // fid → { name, navId, cells: Map<idx, obligation[]> }
    let minIdx = null;

    for (const o of obligations) {
      const idx = monthIndex(o.service_month);
      if (idx == null || idx > currentMonthIdx) continue;
      minIdx = minIdx == null ? idx : Math.min(minIdx, idx);

      const fid = o.facility_id;
      if (!homes.has(fid)) {
        const { name, navId } = homeForFacilityId(fid);
        homes.set(fid, { fid, name, navId, cells: new Map() });
      }
      const cells = homes.get(fid).cells;
      if (!cells.has(idx)) cells.set(idx, []);
      cells.get(idx).push(o);
    }

    if (minIdx == null) return { months: [], rows: [] };

    const months = [];
    for (let i = minIdx; i <= currentMonthIdx; i++) months.push(i);

    const rows = [...homes.values()]
      .map(h => ({
        fid: h.fid,
        name: h.name,
        navId: h.navId,
        cells: months.map(idx => {
          const obs = h.cells.get(idx);
          if (!obs || obs.length === 0) return null;
          const total = obs.reduce((s, o) => s + (Number(o.amount_owed) || 0), 0);
          return { total, status: cellStatus(obs) };
        }),
      }))
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));

    return { months, rows };
  }, [obligations, currentMonthIdx, homeForFacilityId]);

  const backButton = (
    <Button size="sm" variant="outline" onClick={() => navigate("/bed-lease")}>
      <ArrowLeft className="w-3.5 h-3.5 mr-1" /> Back to Bed Lease
    </Button>
  );

  if (loadingObligations) {
    return (
      <div className="flex justify-center items-center py-24">
        <div className="w-7 h-7 border-4 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Bed Lease Payout Dashboard"
        description="At-a-glance payout status per home — what's owed, what's ready to pay, and estimated MasterCare margin."
      >
        {backButton}
      </PageHeader>

      {/* Payout summary cards — computed over service months up to the current month. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-3">
        <SummaryCard label="Still owe" value={usd.format(summary.stillOwe)} color="text-red-600"
          subtitle="Pending MasterCare + payable" />
        <SummaryCard label="Ready to pay now" value={usd.format(summary.readyNow)} color="text-amber-600"
          subtitle="Payable obligations" />
        <SummaryCard label="Paid to date" value={usd.format(summary.paidToDate)} color="text-emerald-600"
          subtitle="Obligations marked paid" />
      </div>

      {/* MasterCare summary cards — real accounting_invoice data (read-only). */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <SummaryCard label="MasterCare revenue" value={usd.format(mcTotals.billed)} color="text-blue-600"
          subtitle="MC billed (invoice total)" />
        <SummaryCard label="MasterCare paid us" value={usd.format(mcTotals.paid)} color="text-emerald-600"
          subtitle="Payments received from MC" />
        <SummaryCard label="MasterCare owes us" value={usd.format(mcTotals.owes)} color="text-red-600"
          subtitle="Open MC invoice balance" />
        <SummaryCard label="Margin (matched MC months)" value={usd.format(matched.margin)}
          color={matched.margin >= 0 ? "text-blue-600" : "text-red-600"}
          subtitle={`${matched.marginPct.toFixed(1)}% · ${matched.matchedMonths} matched resident-months`} />
      </div>

      {/* Per-home × per-month payout grid. */}
      <Card>
        <CardContent className="p-0">
          {grid.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground p-6">No payout obligations recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="sticky left-0 z-10 bg-background text-left font-semibold px-4 py-2 min-w-[180px]">
                      Home
                    </th>
                    {grid.months.map(idx => {
                      const isCurrent = idx === currentMonthIdx;
                      return (
                        <th
                          key={idx}
                          className={`px-3 py-2 text-right font-medium whitespace-nowrap ${
                            isCurrent ? "bg-primary/10 text-foreground font-semibold" : "text-muted-foreground"
                          }`}
                        >
                          {formatMonth(idx)}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {grid.rows.map(row => (
                    <tr
                      key={row.fid}
                      onClick={() => row.navId && navigate(`/bed-lease-detail?id=${row.navId}`)}
                      className={`border-b last:border-b-0 ${row.navId ? "cursor-pointer hover:bg-accent/50" : ""}`}
                    >
                      <td className="sticky left-0 z-10 bg-background font-medium px-4 py-2 min-w-[180px]">
                        {row.name}
                      </td>
                      {row.cells.map((cell, i) => {
                        const isCurrent = grid.months[i] === currentMonthIdx;
                        return (
                          <td
                            key={i}
                            className={`px-3 py-2 text-right whitespace-nowrap border-l ${
                              isCurrent ? "bg-primary/5" : ""
                            }`}
                          >
                            {cell ? (
                              <span className={`inline-block rounded px-2 py-0.5 border ${CELL_STYLE[cell.status]}`}>
                                {usd.format(cell.total)}
                              </span>
                            ) : (
                              <span className="text-muted-foreground/30">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-4 mt-3 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className={`inline-block w-3 h-3 rounded border ${CELL_STYLE.paid}`} /> Paid
        </span>
        <span className="flex items-center gap-1.5">
          <span className={`inline-block w-3 h-3 rounded border ${CELL_STYLE.payable}`} /> Ready to pay
        </span>
        <span className="flex items-center gap-1.5">
          <span className={`inline-block w-3 h-3 rounded border ${CELL_STYLE.pending}`} /> Pending MasterCare
        </span>
      </div>
    </div>
  );
}
