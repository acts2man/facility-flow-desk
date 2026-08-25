import React, { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/PageHeader";
import { mcInvoiceFilter, liveMcInvoices, sumMc, matchedMargin, buildPayoutQueue } from "@/lib/bedLeaseMastercare";
import { isInactiveResident } from "@/lib/residentStatus";
import ReadyToPayQueue from "@/components/bedlease/ReadyToPayQueue";
import PayoutsDuePanel from "@/components/bedlease/PayoutsDuePanel";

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

// Home-month cell status → color precedence: all paid → green; any unpaid
// obligation that MasterCare has cleared → amber ("ready to pay"); otherwise
// (unpaid, MC not cleared) → gray ("pending MasterCare"). `isCleared(o)` reuses
// the same derivation as the Ready-to-Pay queue.
function cellStatus(obs, isCleared) {
  if (obs.every(o => o.status === "paid")) return "paid";
  if (obs.some(o => o.status !== "paid" && isCleared(o))) return "payable";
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
      if (direct) return { name: direct.name, navId: direct.id, notes: direct.notes };
      const fac = facilityById[fid];
      const byNameMatch = fac ? byName[fac.name] : null;
      if (byNameMatch) return { name: byNameMatch.name, navId: byNameMatch.id, notes: byNameMatch.notes };
      return { name: fac?.name || "Unknown home", navId: null, notes: null };
    };
  }, [bedLeaseFacilities, facilities]);

  // Name-only view of the same resolver, for the Payouts Due panel.
  const homeNameFor = useCallback((fid) => homeForFacilityId(fid).name, [homeForFacilityId]);
  // The home's payout instructions (bed_lease_facility.notes) — payee/bank
  // details the Record Payout modal shows before money goes out.
  const homeNoteFor = useCallback((fid) => homeForFacilityId(fid).notes, [homeForFacilityId]);

  // ── Paid to date (service_month <= current month only) ────────────────────
  // The unpaid side is not computed here: the Ready-to-Pay queue is the single
  // derivation for "ready" and "total unpaid", so the cards read its totals.
  const paidToDate = useMemo(() => {
    let total = 0;
    for (const o of obligations) {
      if (o.status !== "paid") continue;
      const idx = monthIndex(o.service_month);
      if (idx == null || idx > currentMonthIdx) continue;
      total += Number(o.amount_owed) || 0;
    }
    return total;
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

  // Resolve every obligation resident id (incl. moved-out) to a real name — for
  // the queue rows and the Record Payout modal's dropdown. Never show a raw id.
  const obligationResidentIds = useMemo(
    () => [...new Set(obligations.map(o => o.resident_id).filter(Boolean))],
    [obligations],
  );
  const { data: obligationResidents = [] } = useQuery({
    queryKey: ["bl-payout-dash-obligation-residents", obligationResidentIds],
    queryFn: () => base44.entities.Resident.filter({ id: { $in: obligationResidentIds } }),
    enabled: obligationResidentIds.length > 0,
  });
  const residentNameById = useMemo(() => {
    const m = {};
    for (const r of obligationResidents) m[r.id] = `${r.first_name || ""} ${r.last_name || ""}`.trim();
    return m;
  }, [obligationResidents]);
  const residentStatusById = useMemo(() => {
    const m = {};
    for (const r of obligationResidents) m[r.id] = r.status;
    return m;
  }, [obligationResidents]);
  const residentNameFor = useCallback(
    (rid) => residentNameById[rid] || (rid ? `Resident ${String(rid).slice(0, 8)}` : "—"),
    [residentNameById],
  );

  // A resident who has moved out (discharged/deceased/evicted/archived) can still
  // carry unpaid months — those are exactly the ones that get forgotten. They stay
  // in the queue; this only tags them.
  const isDischarged = useCallback(
    (rid) => isInactiveResident(residentStatusById[rid]),
    [residentStatusById],
  );

  // Obligations paid from the queue this session — dropped ahead of the refetch.
  const [paidNow, setPaidNow] = useState([]);
  const onRecorded = useCallback((ids) => setPaidNow(prev => [...prev, ...(ids || [])]), []);
  // Same rows minus this session's payouts — what the Record Payout modal lists,
  // so a month paid a moment ago cannot be picked again before the refetch lands.
  const liveObligations = useMemo(
    () => (paidNow.length ? obligations.filter(o => !paidNow.includes(o.id)) : obligations),
    [obligations, paidNow],
  );

  // ── Ready to Pay (derived live) ───────────────────────────────────────────
  // Every unpaid obligation, grouped home → resident → month, each month tagged
  // with whether MasterCare has cleared it. clearedKeys is reused by the grid so
  // its cell colors come from the same derivation as the queue.
  const queue = useMemo(
    () => buildPayoutQueue(liveMcInvoicesRows, obligations, {
      homeNameFor,
      residentNameFor,
      isDischarged,
      dismissedObligationIds: paidNow,
    }),
    [liveMcInvoicesRows, obligations, homeNameFor, residentNameFor, isDischarged, paidNow],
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

    const isCleared = (o) => queue.clearedKeys.has(`${o.resident_id}|${monthIndex(o.service_month)}`);
    const rows = [...homes.values()]
      .map(h => ({
        fid: h.fid,
        name: h.name,
        navId: h.navId,
        cells: months.map(idx => {
          const obs = h.cells.get(idx);
          if (!obs || obs.length === 0) return null;
          const total = obs.reduce((s, o) => s + (Number(o.amount_owed) || 0), 0);
          return { total, status: cellStatus(obs, isCleared) };
        }),
      }))
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));

    return { months, rows };
  }, [obligations, currentMonthIdx, homeForFacilityId, queue]);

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

      {/* Scheduled payouts that are due/overdue — the on-page surface for the
          bed_lease_payout_due alerts. Renders nothing when there are none. */}
      <PayoutsDuePanel
        obligations={obligations}
        residentNameFor={residentNameFor}
        homeNameFor={homeNameFor}
        homeNoteFor={homeNoteFor}
      />

      {/* Payout summary cards. The two unpaid figures come straight off the
          Ready-to-Pay queue, so the cards and the queue can never disagree. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-3">
        <SummaryCard label="Ready to pay now" value={usd.format(queue.readyTotal)} color="text-amber-600"
          subtitle="MC-cleared, unpaid to home" />
        <SummaryCard label="Total unpaid" value={usd.format(queue.unpaidTotal)} color="text-red-600"
          subtitle="Every unpaid obligation, cleared or not" />
        <SummaryCard label="Paid to date" value={usd.format(paidToDate)} color="text-emerald-600"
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

      {/* Ready to Pay queue — every unpaid obligation, home → resident → month,
          with MasterCare clearance per month. Read-only except the Record Payout
          button, which goes through the record_bed_lease_payout RPC. */}
      <ReadyToPayQueue
        queue={queue}
        obligations={liveObligations}
        residentNameFor={residentNameFor}
        homeNoteFor={homeNoteFor}
        onRecorded={onRecorded}
      />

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
