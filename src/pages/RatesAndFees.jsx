import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { llcShortName } from "@/lib/llcLabel";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO, addDays, differenceInDays, isAfter } from "date-fns";
import { Download, TrendingUp } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";

function fmt(n) {
  return "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const DAY_OPTIONS = [30, 60, 90];

function StatCard({ label, value, color = "text-foreground" }) {
  return (
    <Card>
      <CardContent className="p-4 text-center">
        <p className={`text-xl font-bold ${color}`}>{value}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{label}</p>
      </CardContent>
    </Card>
  );
}

function exportCSV(rows, residentMap, profileMap, llcMap) {
  const today = format(new Date(), "yyyy-MM-dd");
  const filename = `scheduled_rate_changes_${today}.csv`;
  const escape = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["Resident Name","Payer","LLC","QB Customer ID","Current Rate","New Rate","Change Amount","Effective Date","Reason","Scheduled By","Profile ID"].map(escape).join(",");
  const lines = rows.map(r => {
    const res = residentMap[r.resident_id];
    const profile = profileMap[r.billing_profile_id];
    const llc = llcMap[r.llc_id];
    return [
      res ? `${res.first_name} ${res.last_name}` : "",
      profile?.payer_name || "",
      llc?.name || "",
      profile?.qb_customer_id || "",
      r.current_rate,
      r.new_rate,
      (r.new_rate - r.current_rate).toFixed(2),
      r.effective_date || "",
      r.change_reason || "",
      r.scheduled_by || "",
      (r.billing_profile_id || "").slice(-8),
    ].map(escape).join(",");
  });
  const csv = [header, ...lines].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

export default function RatesAndFees() {
  const [daysAhead, setDaysAhead] = useState(60);
  const today = new Date();
  const cutoffDate = addDays(today, daysAhead);

  const { data: rateHistory = [], isLoading } = useQuery({
    queryKey: ["billing-rate-history"],
    queryFn: () => base44.entities.BillingRateHistory.list("effective_date"),
  });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: profiles = [] } = useQuery({ queryKey: ["billing-profiles"], queryFn: () => base44.entities.ResidentBillingProfile.list() });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const profileMap  = useMemo(() => Object.fromEntries(profiles.map(p => [p.id, p])), [profiles]);
  const llcMap      = useMemo(() => Object.fromEntries(llcs.map(l => [l.id, l])), [llcs]);

  const upcoming = useMemo(() => rateHistory.filter(r => {
    if (!r.effective_date) return false;
    const eff = parseISO(r.effective_date);
    return isAfter(eff, today) && (eff <= cutoffDate);
  }), [rateHistory, daysAhead]);

  const avgIncrease = upcoming.length ? (upcoming.reduce((s, r) => s + (r.new_rate - r.current_rate), 0) / upcoming.length) : 0;
  const totalImpact = upcoming.reduce((s, r) => s + (r.new_rate - r.current_rate), 0);

  return (
    <div>
      <PageHeader title="Rates & Fees" description="Scheduled billing rate changes">
        <div className="flex items-center gap-1 rounded-md border border-border overflow-hidden">
          {DAY_OPTIONS.map(d => (
            <button key={d} onClick={() => setDaysAhead(d)}
              className={`px-3 py-1.5 text-xs font-medium transition-colors ${daysAhead === d ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}>
              {d}d
            </button>
          ))}
        </div>
        <Button variant="outline" size="sm" onClick={() => exportCSV(upcoming, residentMap, profileMap, llcMap)}>
          <Download className="w-3.5 h-3.5 mr-1.5" />CSV
        </Button>
      </PageHeader>

      <div className="grid grid-cols-3 gap-3 mb-5">
        <StatCard label="Total Scheduled" value={upcoming.length} />
        <StatCard label="Avg Increase" value={fmt(avgIncrease)} color={avgIncrease >= 0 ? "text-emerald-600" : "text-red-600"} />
        <StatCard label="Total Impact" value={(totalImpact >= 0 ? "+" : "") + fmt(totalImpact) + "/mo"} color={totalImpact >= 0 ? "text-emerald-600" : "text-red-600"} />
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : upcoming.length === 0 ? (
            <EmptyState icon={TrendingUp} title="No scheduled changes" description={`No rate changes in the next ${daysAhead} days.`} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resident</TableHead>
                  <TableHead>Payer</TableHead>
                  <TableHead className="hidden md:table-cell">LLC</TableHead>
                  <TableHead>Current Rate</TableHead>
                  <TableHead>New Rate</TableHead>
                  <TableHead>Change</TableHead>
                  <TableHead>Effective Date</TableHead>
                  <TableHead className="hidden lg:table-cell">Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {upcoming.map(r => {
                  const res = residentMap[r.resident_id];
                  const profile = profileMap[r.billing_profile_id];
                  const llc = llcMap[r.llc_id];
                  const delta = r.new_rate - r.current_rate;
                  const daysUntil = differenceInDays(parseISO(r.effective_date), today);
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium text-sm">
                        {res ? `${res.first_name} ${res.last_name}` : <span className="text-muted-foreground italic text-xs">Unknown</span>}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{profile?.payer_name || "—"}</TableCell>
                      <TableCell className="hidden md:table-cell">
                        {llc && <Badge variant="outline" className="text-xs">{llcShortName(llc)}</Badge>}
                      </TableCell>
                      <TableCell className="font-mono text-sm">{fmt(r.current_rate)}</TableCell>
                      <TableCell className="font-mono text-sm text-emerald-600">{fmt(r.new_rate)}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className={`text-xs font-semibold ${delta >= 0 ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-red-50 text-red-700 border-red-200"}`}>
                          {delta >= 0 ? "+" : ""}{fmt(delta)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">
                        <p>{r.effective_date ? format(parseISO(r.effective_date), "MMM d, yyyy") : "—"}</p>
                        <p className="text-xs text-muted-foreground">in {daysUntil}d</p>
                      </TableCell>
                      <TableCell className="hidden lg:table-cell text-xs text-muted-foreground max-w-xs truncate">{r.change_reason || "—"}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}