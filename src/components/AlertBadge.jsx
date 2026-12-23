import React, { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { Badge } from "@/components/ui/badge";
import { differenceInDays, parseISO } from "date-fns";
import { filterVisibleAlerts, canSeeAlertCategory } from "@/lib/alertVisibility";
import { todayLA } from "@/lib/dateLA";
import { filterAllColumns } from "@/lib/paginatedFetch";
import { isMissingReceipt, MISSING_RECEIPT_COLUMNS, RECEIPT_DATE_FILTER } from "@/lib/receiptRequired";

/**
 * AlertBadge component
 * Displays unresolved alert count for a given category
 * All users see every alert (per-role filter removed) EXCEPT placement_approval
 * alerts, which stay restricted to home_director / executive_director + admin.
 *
 * Home Director and Team Lead (compliance_manager) get a trimmed view: the
 * billing / billing_setup / finance / placement categories are hidden entirely
 * and the alerts they still see are scoped to their own role/user (shared with
 * AlertCenter via src/lib/alertVisibility.js so counts and lists agree).
 *
 * Special handling for "finance" category: computes count from invoices, transactions, collections
 */
export default function AlertBadge({ category = null, showZero = false }) {
  const { user, functionalRole } = useAuth();
  const isAdmin = user?.role === "admin";
  const today = new Date();
  const queryClient = useQueryClient();

  // Restricted roles (Home Director / Team Lead) never see the billing /
  // billing_setup / finance / placement categories — nav entry, badge, and the
  // computed finance branch alike (STEP 1). Suppress the whole component for
  // those (category, role) pairs before any fetch or render.
  // Administrator Overseer has no Alert Center, so she gets no company-wide count (owner 2026-12-17).
  const categoryHiddenForRole = functionalRole === "home_overseer" || (category != null && !canSeeAlertCategory(functionalRole, category));

  // For "finance" category, fetch financial data
  const { data: financeData = null } = useQuery({
    queryKey: ["finance-alerts", category],
    enabled: !categoryHiddenForRole,
    // Counts only, computed in the database. This badge sits in the sidebar on
    // every page; it used to download EVERY bank_transaction row (12,000+) and
    // every invoice just to count them, again on each window focus.
    //   overdue          = not paid/void, due_date before today (Pacific). Same
    //                      rows as the old differenceInDays(today, due) > 0;
    //                      a NULL due_date never matches, as before.
    //   uncoded          = status pending_coding
    //   missingReceipts  = status coded, receipt_url IS NULL, charged on/after
    //                      RECEIPTS_REQUIRED_FROM and not a recurring bill
    //                      (src/lib/receiptRequired.js)
    queryFn: async () => {
      if (category !== "finance") return null;
      const [overdueCount, uncodedCount, missingReceiptCount, collections] = await Promise.all([
        base44.entities.AccountingInvoice.count({ status: { $nin: ["paid", "void"] }, due_date: { $lt: todayLA() } }),
        base44.entities.BankTransaction.count({ status: "pending_coding" }),
        filterAllColumns("BankTransaction", MISSING_RECEIPT_COLUMNS, { status: "coded", receipt_url: null, ...RECEIPT_DATE_FILTER }).then(rows => rows.filter(isMissingReceipt).length),
        base44.entities.CollectionCase.list("-created_date", 500),
      ]);
      return { overdueCount, uncodedCount, missingReceiptCount, collections };
    },
    staleTime: 5000,
  });

  // Subscribe to SystemAlert changes for real-time updates
  useEffect(() => {
    const unsubscribe = base44.entities.SystemAlert.subscribe((event) => {
      queryClient.invalidateQueries({ queryKey: ["system-alerts"] });
      queryClient.invalidateQueries({ queryKey: ["system-alerts-full"] });
      queryClient.invalidateQueries({ queryKey: ["finance-alerts"] });
    });
    return unsubscribe;
  }, [queryClient]);

  // Subscribe to financial entity changes for real-time updates
  useEffect(() => {
    const unsubs = [];
    if (category === "finance" || category === null) {
      unsubs.push(base44.entities.AccountingInvoice.subscribe(() => {
        queryClient.invalidateQueries({ queryKey: ["accounting-invoices"] });
        queryClient.invalidateQueries({ queryKey: ["finance-alerts"] });
      }));
      unsubs.push(base44.entities.BankTransaction.subscribe(() => {
        queryClient.invalidateQueries({ queryKey: ["bank-transactions"] });
        queryClient.invalidateQueries({ queryKey: ["finance-alerts"] });
      }));
      unsubs.push(base44.entities.CollectionCase.subscribe(() => {
        queryClient.invalidateQueries({ queryKey: ["collection-cases"] });
        queryClient.invalidateQueries({ queryKey: ["finance-alerts"] });
      }));
    }
    return () => unsubs.forEach(u => u());
  }, [queryClient, category]);

  // For system alerts, use standard domain filter
  const { data: systemAlerts = [] } = useQuery({
    queryKey: ["system-alerts", category, user?.role, user?.id, functionalRole],
    enabled: !categoryHiddenForRole,
    queryFn: async () => {
      if (category === "finance") return []; // finance handled separately above
      const queryFilter = { resolved_at: null };
      if (category) queryFilter.alert_domain = category;
      const raw = await base44.entities.SystemAlert.filter(queryFilter);
      // Shared visibility rules (task-assignee scope, admin short-circuit,
      // placement_approval gate, and the Home Director / Team Lead trim) live in
      // filterVisibleAlerts so this badge and the Alert Center list never
      // disagree. See src/lib/alertVisibility.js.
      return filterVisibleAlerts(raw, {
        functionalRole,
        userId: user?.id,
        isAdmin,
      });
    },
    staleTime: 5000,
  });

  // Compute finance alert count
  let financeCount = 0;
  if (category === "finance" && financeData) {
    const staleCases = financeData.collections.filter(c => {
      if (c.status === "closed" || c.status === "resolved") return false;
      if (!c.last_attempt_date) return true;
      return differenceInDays(today, parseISO(c.last_attempt_date)) >= 7;
    });
    financeCount = financeData.overdueCount + financeData.uncodedCount + financeData.missingReceiptCount + staleCases.length;
  }

  // Hidden category for this role → render nothing at all (STEP 1).
  if (categoryHiddenForRole) return null;

  const alerts = category === "finance" ? [] : systemAlerts;
  const totalCount = category === "finance" ? financeCount : alerts.length;

  if (totalCount === 0 && !showZero) return null;

  // Determine severity
  const hasCritical = category === "finance" 
    ? financeData?.collections?.some(c => c.status !== "closed" && (!c.last_attempt_date || differenceInDays(today, parseISO(c.last_attempt_date)) >= 7))
    : alerts.some(a => a.severity === "critical");
  const hasWarning = category === "finance" ? true : alerts.some(a => a.severity === "warning");

  const badgeClass = hasCritical
    ? "bg-red-100 text-red-700"
    : hasWarning
      ? "bg-yellow-100 text-yellow-700"
      : "bg-blue-100 text-blue-700";

  return (
    <Badge className={`text-xs border-0 ml-auto ${badgeClass}`}>
      {totalCount}
    </Badge>
  );
}