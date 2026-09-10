import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { differenceInDays, parseISO } from "date-fns";
import { Link } from "react-router-dom";
import { DollarSign, Users, AlertTriangle, TrendingUp, FileText, CreditCard, BarChart2, AlertCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import FinanceWrapper from "@/components/finance/FinanceWrapper";
import ScopeSelector from "@/components/finance/ScopeSelector";
import { useLLC } from "@/components/finance/LLCContext";
import { formatCurrency, safeFormat } from "@/lib/financeUtils";
import { LIVE_RESIDENT_STATUSES } from "@/lib/residentStatus";

const AGING_COLORS = {
  current: "text-emerald-600",
  "0-30":  "text-yellow-600",
  "31-60": "text-orange-500",
  "61-90": "text-orange-600",
  "90+":   "text-red-600 font-bold",
};

function StatCard({ title, amount, color, icon: Icon, breakdown, llcs }) {
  return (
    <Card>
      <CardContent className="p-4">
        {breakdown && breakdown.length > 1 && (
          <div className="mb-3 space-y-1">
            {breakdown.map(b => (
              <div key={b.llcId} className="flex justify-between text-xs text-muted-foreground">
                <span>{b.name}</span>
                <span className="font-mono">{formatCurrency(b.amount)}</span>
              </div>
            ))}
            <div className="border-t border-border mt-1 pt-1" />
          </div>
        )}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs text-muted-foreground">{title}</p>
            <p className={`text-2xl font-bold mt-1 ${color}`}>{amount}</p>
          </div>
          <Icon className={`w-8 h-8 opacity-20 ${color}`} />
        </div>
      </CardContent>
    </Card>
  );
}

function RevenueLedgerInner() {
  const { scopeLLCIds, allLLCs } = useLLC();

  const { data: invoices = [], isLoading: loadingInv } = useQuery({
    queryKey: ["accounting-invoices", "open-by-llc", scopeLLCIds],
    queryFn: () => base44.entities.AccountingInvoice.filter({ status: { $in: ["open", "overdue"] } }, "-due_date", 300),
  });

  // Resident head-count per LLC shown alongside AR. This is a CENSUS, so it must
  // include both live statuses — filtering on 'placed' alone dropped every
  // 'active' resident and undercounted most LLCs to near zero.
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "live"],
    queryFn: () => base44.entities.Resident.filter({ status: { $in: LIVE_RESIDENT_STATUSES } }),
  });

  const llcMap = useMemo(() => Object.fromEntries(allLLCs.map(l => [l.id, l])), [allLLCs]);

  const scopedInvoices = useMemo(() =>
    invoices.filter(inv => scopeLLCIds.includes(inv.llc_id)),
    [invoices, scopeLLCIds]
  );

  const scopedResidents = useMemo(() =>
    residents.filter(r => scopeLLCIds.includes(r.llc_id)),
    [residents, scopeLLCIds]
  );

  const { current, days30, days60, days90plus } = useMemo(() => {
    let current = 0, days30 = 0, days60 = 0, days90plus = 0;
    for (const inv of scopedInvoices) {
      if (!inv.balance || inv.balance <= 0 || !inv.due_date) continue;
      const d = differenceInDays(new Date(), parseISO(inv.due_date));
      if (d <= 0) current += inv.balance;
      else if (d <= 30) days30 += inv.balance;
      else if (d <= 60) days60 += inv.balance;
      else days90plus += inv.balance;
    }
    return { current, days30, days60, days90plus };
  }, [scopedInvoices]);

  // Per-LLC breakdowns
  const llcBreakdown = (bucketFn) => allLLCs
    .filter(l => scopeLLCIds.includes(l.id))
    .map(l => ({
      llcId: l.id,
      name: l.name,
      amount: scopedInvoices
        .filter(inv => inv.llc_id === l.id && inv.balance > 0 && inv.due_date)
        .reduce((sum, inv) => {
          const d = differenceInDays(new Date(), parseISO(inv.due_date));
          return bucketFn(d) ? sum + inv.balance : sum;
        }, 0),
    }));

  const residentsByLLC = useMemo(() => {
    const map = {};
    for (const r of scopedResidents) {
      map[r.llc_id] = (map[r.llc_id] || 0) + 1;
    }
    return map;
  }, [scopedResidents]);

  // Aging rows for detail table
  const agingRows = [
    { label: "Current (not yet due)", color: "text-emerald-600", invoices: scopedInvoices.filter(i => i.balance > 0 && i.due_date && differenceInDays(new Date(), parseISO(i.due_date)) <= 0) },
    { label: "1–30 days overdue",     color: "text-yellow-600",  invoices: scopedInvoices.filter(i => i.balance > 0 && i.due_date && differenceInDays(new Date(), parseISO(i.due_date)) >= 1 && differenceInDays(new Date(), parseISO(i.due_date)) <= 30) },
    { label: "31–60 days overdue",    color: "text-orange-500",  invoices: scopedInvoices.filter(i => i.balance > 0 && i.due_date && differenceInDays(new Date(), parseISO(i.due_date)) >= 31 && differenceInDays(new Date(), parseISO(i.due_date)) <= 60) },
    { label: "61–90 days overdue",    color: "text-orange-600",  invoices: scopedInvoices.filter(i => i.balance > 0 && i.due_date && differenceInDays(new Date(), parseISO(i.due_date)) >= 61 && differenceInDays(new Date(), parseISO(i.due_date)) <= 90) },
    { label: "90+ days overdue",      color: "text-red-600",     invoices: scopedInvoices.filter(i => i.balance > 0 && i.due_date && differenceInDays(new Date(), parseISO(i.due_date)) > 90) },
  ];

  return (
    <div>
      <PageHeader title="Revenue Ledger" description="Outstanding invoice aging and resident billing overview">
        <ScopeSelector />
      </PageHeader>

      {/* Stat Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard title="Total Residents" amount={scopedResidents.length} color="text-primary" icon={Users} />
        <StatCard title="Current (0–30 days)" amount={formatCurrency(current)} color="text-emerald-600" icon={DollarSign} breakdown={llcBreakdown(d => d <= 0)} />
        <StatCard title="30–60 Days" amount={formatCurrency(days30)} color="text-yellow-600" icon={AlertTriangle} breakdown={llcBreakdown(d => d >= 1 && d <= 30)} />
        <StatCard title="60–90+ Days" amount={formatCurrency(days60 + days90plus)} color="text-red-600" icon={AlertCircle} breakdown={llcBreakdown(d => d > 30)} />
      </div>

      <div className="grid lg:grid-cols-3 gap-6">
        {/* Left: 2/3 */}
        <div className="lg:col-span-2 space-y-6">
          {/* Active Billing by LLC */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Active Residents by LLC</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {allLLCs.filter(l => scopeLLCIds.includes(l.id)).map(l => (
                  <Link key={l.id} to={`/residents?llc_id=${l.id}`} className="block p-3 rounded-lg border border-border hover:border-primary/50 hover:bg-accent transition-colors">
                    <p className="text-xs text-muted-foreground truncate">{l.name}</p>
                    <p className="text-xl font-bold text-foreground mt-1">{residentsByLLC[l.id] || 0}</p>
                    <p className="text-xs text-muted-foreground">residents</p>
                  </Link>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Aging Detail */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">Outstanding Invoice Summary</CardTitle>
                <Link to="/finance-reports" className="text-xs text-primary hover:underline">View All →</Link>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <table className="w-full text-sm">
                <tbody>
                  {agingRows.map(row => (
                    <tr key={row.label} className="border-b border-border last:border-0">
                      <td className={`px-4 py-2.5 font-medium text-xs ${row.color}`}>{row.label}</td>
                      <td className="px-4 py-2.5 text-right text-xs text-muted-foreground">{row.invoices.length} invoices</td>
                      <td className={`px-4 py-2.5 text-right font-mono font-semibold text-xs ${row.color}`}>
                        {formatCurrency(row.invoices.reduce((s, i) => s + (i.balance || 0), 0))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>

        {/* Right: 1/3 — Quick Actions */}
        <div>
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Quick Actions</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Link to="/finance-reports">
                <Button variant="outline" className="w-full justify-start gap-2 text-sm h-9">
                  <BarChart2 className="w-4 h-4" /> Generate Report
                </Button>
              </Link>
              <Link to="/finance-collections">
                <Button variant="outline" className="w-full justify-start gap-2 text-sm h-9">
                  <AlertCircle className="w-4 h-4" /> Collections
                </Button>
              </Link>
              <Link to="/transaction-reconciliation">
                <Button variant="outline" className="w-full justify-start gap-2 text-sm h-9">
                  <CreditCard className="w-4 h-4" /> Reconciliation
                </Button>
              </Link>
              <Link to="/finance-gl">
                <Button variant="outline" className="w-full justify-start gap-2 text-sm h-9">
                  <FileText className="w-4 h-4" /> GL Journal Entries
                </Button>
              </Link>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

export default function RevenueLedger() {
  return <FinanceWrapper><RevenueLedgerInner /></FinanceWrapper>;
}