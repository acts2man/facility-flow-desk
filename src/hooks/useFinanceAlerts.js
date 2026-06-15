import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { differenceInDays, parseISO, addDays } from "date-fns";

// Prefer the invoice's explicit due_date when present (legacy imports always set it).
// Otherwise compute from invoice.date + payer terms + grace period.
// (Moved verbatim from FinanceAlerts.jsx so the page and the Billing Hub agree.)
export function calculateDueDate(invoice, payerAlias) {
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

/**
 * useFinanceAlerts — single source of truth for the four finance worklist
 * buckets, shared by the FinanceAlerts page and the Billing Hub.
 *
 * Bucket logic is lifted VERBATIM from FinanceAlerts.jsx:
 *   - overdue          : unpaid/non-void/non-credit invoices past their due date
 *   - uncoded          : BankTransaction status === "pending_coding"
 *   - missingReceipts  : BankTransaction status === "coded" && !receipt_url
 *   - staleCollections : open CollectionCase with no attempt in 7+ days
 *
 * Returns the bucket ARRAYS (so the page can render its lists unchanged) plus
 * `total` (sum of the four counts) and the lookup maps the page rows use.
 */
export function useFinanceAlerts() {
  const today = new Date();

  const { data: invoices = [], isLoading: invLoading } = useQuery({
    queryKey: ["accounting-invoices", "all"],
    queryFn: () => base44.entities.AccountingInvoice.list("-date", 2000),
  });
  const { data: transactions = [], isLoading: txLoading } = useQuery({
    queryKey: ["bank-transactions", "all"],
    queryFn: () => base44.entities.BankTransaction.list("", 5000),
  });
  const { data: collectionCases = [], isLoading: ccLoading } = useQuery({
    queryKey: ["collection-cases", "all"],
    queryFn: () => base44.entities.CollectionCase.list("-created_date", 500),
  });
  const { data: residents = [], isLoading: resLoading } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });
  const { data: payerAliases = [], isLoading: aliasLoading } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);

  // Alert 1: Overdue invoices (corrected calculation)
  const overdue = useMemo(() =>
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
  const uncoded = useMemo(() =>
    transactions.filter(t => t.status === "pending_coding"),
    [transactions]
  );

  // Alert 3: Missing receipts on coded transactions
  const missingReceipts = useMemo(() =>
    transactions.filter(t => t.status === "coded" && !t.receipt_url),
    [transactions]
  );

  // Alert 4: Collection cases with no attempt in 7+ days
  const staleCollections = useMemo(() =>
    collectionCases.filter(c => {
      if (c.status === "closed" || c.status === "resolved") return false;
      if (!c.last_attempt_date) return true; // Never attempted
      return differenceInDays(today, parseISO(c.last_attempt_date)) >= 7;
    }),
    [collectionCases]
  );

  const total = overdue.length + uncoded.length + missingReceipts.length + staleCollections.length;
  const loading = invLoading || txLoading || ccLoading || resLoading || aliasLoading;

  return { loading, overdue, uncoded, missingReceipts, staleCollections, total, residentMap, aliasMap };
}

export default useFinanceAlerts;
