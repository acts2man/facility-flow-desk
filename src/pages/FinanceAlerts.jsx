import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useNavigate } from "react-router-dom";
import { differenceInDays, parseISO, addDays } from "date-fns";
import { AlertTriangle, FileX, Code2, Clock, ArrowRight, CheckCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/PageHeader";
import { safeFormat } from "@/lib/financeUtils";

const fmt = (n) => "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2 });

// Prefer the invoice's explicit due_date when present (legacy imports always set it).
// Otherwise compute from invoice.date + payer terms + grace period.
function calculateDueDate(invoice, payerAlias) {
  if (invoice.due_date) {
    try { return parseISO(invoice.due_date); } catch { /* fall through */ }
  }
  if (!invoice.date) return null;
  let termsDays = 30; // default
  let graceDays = 5; // default

  if (payerAlias?.canonical?.toLowerCase().includes("mastercare") && payerAlias.canonical.toLowerCase().includes("recuperative")) {
    termsDays = 45;
  } else if (payerAlias?.canonical?.toLowerCase().includes("private")) {
    termsDays = 30;
  } else if (payerAlias?.payment_terms_days) {
    termsDays = payerAlias.payment_terms_days;
  }

  if (payerAlias?.grace_period_days) {
    graceDays = payerAlias.grace_period_days;
  }

  return addDays(parseISO(invoice.date), termsDays + graceDays);
}

export default function FinanceAlerts() {
  const navigate = useNavigate();
  const today = new Date();

  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "all"],
    queryFn: () => base44.entities.AccountingInvoice.list("-date", 2000),
  });
  const { data: transactions = [] } = useQuery({
    queryKey: ["bank-transactions", "all"],
    queryFn: () => base44.entities.BankTransaction.list("", 5000),
  });
  const { data: collectionCases = [] } = useQuery({
    queryKey: ["collection-cases", "all"],
    queryFn: () => base44.entities.CollectionCase.list("-created_date", 500),
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);

  // Alert 1: Overdue invoices (corrected calculation)
  const overdueInvoices = useMemo(() =>
    invoices.filter(inv => {
      if (inv.status === "paid" || inv.status === "void" || inv.status === "credit_memo") return false;
      const alias = aliasMap[inv.payer_alias_id];
      const calculatedDueDate = calculateDueDate(inv, alias);
      if (!calculatedDueDate) return false;
      return differenceInDays(today, calculatedDueDate) > 0;
    }).sort((a, b) => {
      const aliasA = aliasMap[a.payer_alias_id];
      const aliasB = aliasMap[b.payer_alias_id];
      const dateA = calculateDueDate(a, aliasA);
      const dateB = calculateDueDate(b, aliasB);
      return (dateA || new Date()).getTime() - (dateB || new Date()).getTime();
    }),
    [invoices, aliasMap]
  );

  // Alert 2: Uncategorized transactions
  const uncategorized = useMemo(() =>
    transactions.filter(t => t.status === "pending_coding"),
    [transactions]
  );

  // Alert 3: Missing receipts on coded transactions
  const missingReceipts = useMemo(() =>
    transactions.filter(t => t.status === "coded" && !t.receipt_url),
    [transactions]
  );

  // Alert 4: Collection cases with no attempt in 7+ days
  const staleCases = useMemo(() =>
    collectionCases.filter(c => {
      if (c.status === "closed" || c.status === "resolved") return false;
      if (!c.last_attempt_date) return true; // Never attempted
      return differenceInDays(today, parseISO(c.last_attempt_date)) >= 7;
    }),
    [collectionCases]
  );

  const allClear = overdueInvoices.length === 0 && uncategorized.length === 0 && missingReceipts.length === 0 && staleCases.length === 0;

  // eslint-disable-next-line react/display-name
  const AlertSection = ({ icon: Icon, title, count, color, children, actionLabel, onAction }) => (
    <Card className={count > 0 ? `border-${color}-200` : ""}>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Icon className={`w-4 h-4 text-${color}-600`} />
            <CardTitle className="text-sm font-semibold">{title}</CardTitle>
            <Badge className={count > 0 ? `bg-${color}-100 text-${color}-700 border-0` : "bg-gray-100 text-gray-600 border-0"}>
              {count}
            </Badge>
          </div>
          {count > 0 && onAction && (
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onAction}>
              {actionLabel} <ArrowRight className="w-3 h-3 ml-1" />
            </Button>
          )}
        </div>
      </CardHeader>
      {count > 0 && <CardContent className="pt-0">{children}</CardContent>}
    </Card>
  );

  return (
    <div>
      <PageHeader title="Finance Alerts" description="Overdue items, missing data, and collection follow-ups" />

      {allClear && (
        <Card className="border-emerald-200 bg-emerald-50">
          <CardContent className="p-6 text-center">
            <CheckCircle className="w-10 h-10 text-emerald-500 mx-auto mb-2" />
            <p className="text-sm font-semibold text-emerald-700">All clear — no open alerts</p>
            <p className="text-xs text-emerald-600 mt-1">All invoices current, transactions coded, receipts attached, collections active</p>
          </CardContent>
        </Card>
      )}

      <div className="space-y-4 mt-2">
        {/* Overdue Invoices */}
        <AlertSection icon={AlertTriangle} title="Overdue Invoices" count={overdueInvoices.length} color="red"
          actionLabel="View Overdue" onAction={() => navigate("/finance-reports?report=overdue_invoices")}>
          <div className="space-y-1.5 max-h-64 overflow-y-auto">
            {overdueInvoices.slice(0, 20).map(inv => {
              const alias = aliasMap[inv.payer_alias_id];
              const calculatedDueDate = calculateDueDate(inv, alias);
              const daysOverdue = calculatedDueDate ? differenceInDays(today, calculatedDueDate) : 0;
              const resident = residentMap[inv.resident_id];
              return (
                <div key={inv.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-red-50 text-xs">
                  <div>
                    <span className="font-medium">{inv.number || "Draft"}</span>
                    {resident && <span className="text-muted-foreground ml-2">{resident.first_name} {resident.last_name}</span>}
                    <span className="text-red-600 ml-2 font-semibold">{daysOverdue}d overdue</span>
                  </div>
                  <span className="font-semibold text-red-700">{fmt(inv.balance || inv.total)}</span>
                </div>
              );
            })}
            {overdueInvoices.length > 20 && <p className="text-xs text-muted-foreground text-center pt-1">+ {overdueInvoices.length - 20} more</p>}
          </div>
        </AlertSection>

        {/* Uncategorized Transactions */}
        <AlertSection icon={Code2} title="Uncategorized Transactions" count={uncategorized.length} color="amber"
          actionLabel="Code Transactions" onAction={() => navigate("/expense-coding")}>
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {uncategorized.slice(0, 15).map(t => (
              <div key={t.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-amber-50 text-xs">
                <div>
                  <span className="font-medium">{t.vendor_name || t.description?.slice(0, 40)}</span>
                  <span className="text-muted-foreground ml-2">{safeFormat(t.transaction_date)}</span>
                </div>
                <span className="font-semibold">{fmt(t.amount)}</span>
              </div>
            ))}
            {uncategorized.length > 15 && <p className="text-xs text-muted-foreground text-center pt-1">+ {uncategorized.length - 15} more</p>}
          </div>
        </AlertSection>

        {/* Missing Receipts */}
        <AlertSection icon={FileX} title="Missing Receipts (coded transactions)" count={missingReceipts.length} color="orange"
          actionLabel="Review Coded" onAction={() => navigate("/coded-transactions")}>
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {missingReceipts.slice(0, 15).map(t => (
              <div key={t.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-orange-50 text-xs">
                <div>
                  <span className="font-medium">{t.vendor_name || t.description?.slice(0, 40)}</span>
                  <span className="text-muted-foreground ml-2">{safeFormat(t.transaction_date)}</span>
                </div>
                <span className="font-semibold">{fmt(t.amount)}</span>
              </div>
            ))}
            {missingReceipts.length > 15 && <p className="text-xs text-muted-foreground text-center pt-1">+ {missingReceipts.length - 15} more</p>}
          </div>
        </AlertSection>

        {/* Stale Collection Cases */}
        <AlertSection icon={Clock} title="Collection Cases — No Attempt in 7+ Days" count={staleCases.length} color="purple"
          actionLabel="View Follow-Ups" onAction={() => navigate("/finance-reports?report=followup_required")}>
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {staleCases.slice(0, 15).map(c => {
              const resident = residentMap[c.resident_id];
              const daysSince = c.last_attempt_date ? differenceInDays(today, parseISO(c.last_attempt_date)) : null;
              return (
                <div key={c.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-purple-50 text-xs">
                  <div>
                    <span className="font-medium">{resident ? `${resident.first_name} ${resident.last_name}` : "Unknown"}</span>
                    <span className="text-muted-foreground ml-2">
                      {daysSince !== null ? `${daysSince}d since last contact` : "Never contacted"}
                    </span>
                  </div>
                  <span className="font-semibold text-red-700">{fmt(c.balance_due)}</span>
                </div>
              );
            })}
            {staleCases.length > 15 && <p className="text-xs text-muted-foreground text-center pt-1">+ {staleCases.length - 15} more</p>}
          </div>
        </AlertSection>
      </div>
    </div>
  );
}