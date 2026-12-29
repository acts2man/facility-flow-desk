import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Download, Loader2 } from "lucide-react";
import { exportCSV, exportXLSX } from "@/lib/reportExporters";
import { todayLA } from "@/lib/dateLA";
import { moneyTotals, money, placementExport, placementSummaryQueryKey } from "@/lib/placementMoneyReport";

// Placements & Payouts — read-only. Counts and money come from
// public.placement_report_summary(); amounts are shown only to the payout seats.
function startOfYear(today) {
  return `${today.slice(0, 4)}-01-01`;
}

function Tile({ label, value, hint }) {
  return (
    <Card><CardContent className="p-4">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-xl font-semibold text-gray-900">{value}</p>
      {hint && <p className="text-xs text-gray-400 mt-1">{hint}</p>}
    </CardContent></Card>
  );
}

export default function PlacementMoneyReport() {
  const today = todayLA();
  const [from, setFrom] = useState(startOfYear(today));
  const [to, setTo] = useState(today);
  const ready = !!from && !!to && from <= to;

  const { data, isLoading, error } = useQuery({
    queryKey: placementSummaryQueryKey(from, to),
    enabled: ready,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("placement_report_summary", { p_from: from, p_to: to });
      if (error) throw error;
      return data;
    },
  });

  const totals = moneyTotals(data);
  const showMoney = !!data?.money_visible;
  const doExport = (fn) => {
    const { headers, rows } = placementExport(data);
    fn({ filename: `placements-and-payouts-${from}-to-${to}`, headers, rows });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-bold text-gray-900">Placements & Payouts</h2>
        <p className="text-sm text-gray-500 mt-1">
          Who placed how many, by move-in date{showMoney ? ", and placement fees earned next to agent and outside-company payouts" : ""}.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label className="text-xs font-medium text-gray-500">Move-in from</label>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-44" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-gray-500">to</label>
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-44" />
        </div>
        <Button variant="outline" size="sm" disabled={!data} onClick={() => doExport(exportCSV)}><Download className="w-4 h-4 mr-1" />CSV</Button>
        <Button variant="outline" size="sm" disabled={!data} onClick={() => doExport(exportXLSX)}><Download className="w-4 h-4 mr-1" />Excel</Button>
      </div>

      {!ready && <p className="text-sm text-amber-700">Choose a start date on or before the end date.</p>}
      {isLoading && <p className="text-sm text-gray-500"><Loader2 className="inline w-4 h-4 animate-spin mr-1" />Loading…</p>}
      {error && <p className="text-sm text-red-600">Could not load the report: {error.message}</p>}

      {data && (
        <>
          {totals && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Tile label="Placement fees earned" value={money(totals.feeEarned)} hint={`${money(totals.feeCollected)} collected`} />
              <Tile label="Agent payouts" value={money(totals.agentOwed)} hint={`${money(totals.agentPaid)} paid`} />
              <Tile label="Outside company payouts" value={money(totals.companyOwed)} hint={`${money(totals.companyPaid)} paid`} />
              <Tile label="Net (fees minus payouts)" value={money(totals.net)}
                hint={totals.notPriced ? `${totals.notPriced} placement(s) not priced yet` : null} />
            </div>
          )}
          {totals?.noPayoutRecord > 0 && (
            <p className="text-xs text-gray-500">
              {totals.noPayoutRecord} placement(s) in this range have no payout record (move-ins before Nov 1, 2026 were paid outside the CRM), so they add no money.
            </p>
          )}

          <Card><CardContent className="p-4">
            <h3 className="font-semibold text-gray-800 mb-2">By agent</h3>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-gray-500"><th className="py-1">Agent</th><th>Placed</th><th>Closed – Lost</th></tr></thead>
              <tbody>
                {(data.agents || []).map((a) => (
                  <tr key={a.agent} className="border-t"><td className="py-1">{a.agent}</td><td>{a.placements}</td><td>{a.lost}</td></tr>
                ))}
                {!(data.agents || []).length && <tr><td colSpan={3} className="py-2 text-gray-400">No placements in this range.</td></tr>}
              </tbody>
            </table>
          </CardContent></Card>

          <Card><CardContent className="p-4 overflow-x-auto">
            <h3 className="font-semibold text-gray-800 mb-2">Placements ({(data.placements || []).length})</h3>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-gray-500">
                <th className="py-1">Resident</th><th>Agent</th><th>Move-in</th><th>Outside company</th>
                {showMoney && <><th>Fee</th><th>Agent payouts</th><th>Outside payout</th></>}
              </tr></thead>
              <tbody>
                {(data.placements || []).map((r) => (
                  <tr key={r.lead_id} className="border-t">
                    <td className="py-1"><a className="text-blue-600 hover:underline" href={`/leads/${r.lead_id}`}>{r.name}</a></td>
                    <td>{r.agent}</td><td>{r.move_in}</td><td>{r.outside_company || ""}</td>
                    {showMoney && <>
                      <td>{r.fee_not_priced ? "Not priced yet" : money(r.fee_earned)}</td>
                      <td>{r.agent_not_priced ? "Needs review" : <>{money(r.agent_owed)}{r.agent_owed > 0 && ` (${money(r.agent_paid)} paid)`}</>}</td>
                      <td>{r.company_not_priced ? "Needs terms" : money(r.company_owed)}</td>
                    </>}
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent></Card>

          {(data.outside_placements || []).length > 0 && (
            <Card><CardContent className="p-4">
              <h3 className="font-semibold text-gray-800 mb-2">Outside placements (one-time fees from partner homes)</h3>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-gray-500"><th className="py-1">Resident</th><th>Agent</th><th>Move-in</th>{showMoney && <><th>Fee</th><th>Collected</th></>}</tr></thead>
                <tbody>
                  {data.outside_placements.map((o) => (
                    <tr key={o.id} className="border-t"><td className="py-1">{o.resident_name}</td><td>{o.agent}</td><td>{o.move_in}</td>
                      {showMoney && <><td>{money(o.fee)}</td><td>{money(o.collected)}</td></>}</tr>
                  ))}
                </tbody>
              </table>
            </CardContent></Card>
          )}
        </>
      )}
    </div>
  );
}
