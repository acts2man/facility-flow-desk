import React, { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { Badge } from "@/components/ui/badge";
import { differenceInDays, parseISO } from "date-fns";

/**
 * AlertBadge component
 * Displays unresolved alert count for a given category
 * All users see every alert (per-role filter removed) EXCEPT placement_approval
 * alerts, which stay restricted to home_director / executive_director + admin
 * 
 * Special handling for "finance" category: computes count from invoices, transactions, collections
 */
export default function AlertBadge({ category = null, showZero = false }) {
  const { user, functionalRole } = useAuth();
  const isAdmin = user?.role === "admin";
  const today = new Date();
  const queryClient = useQueryClient();

  // For "finance" category, fetch financial data
  const { data: financeData = null } = useQuery({
    queryKey: ["finance-alerts", category],
    queryFn: async () => {
      if (category !== "finance") return null;
      const invoices = await base44.entities.AccountingInvoice.list("-date", 2000);
      const transactions = await base44.entities.BankTransaction.list("", 5000);
      const collections = await base44.entities.CollectionCase.list("-created_date", 500);
      return { invoices, transactions, collections };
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
    queryKey: ["system-alerts", category, user?.role, user?.id],
    queryFn: async () => {
      if (category === "finance") return []; // finance handled separately above
      const queryFilter = { resolved_at: null };
      if (category) queryFilter.alert_domain = category;
      const raw = await base44.entities.SystemAlert.filter(queryFilter);
      // Task-domain scoping (v1): a task alert is visible ONLY to its assignee
      // (assigned_to_user_id === current user id). Applied to EVERY user,
      // including admins, and BEFORE the admin/placement gates below so it
      // never widens. assigned_to_user_id is text; compare as strings. Every
      // other alert_domain is untouched.
      const uid = user?.id != null ? String(user.id) : null;
      const all = raw.filter(a =>
        a.alert_domain !== "task" ||
        (uid && String(a.assigned_to_user_id) === uid),
      );
      if (isAdmin) return all;
      return all.filter(a => {
        // Placement-approval alerts are visible only to the approver roles
        // (Home Director / Executive Director) + admin (handled above).
        // Generic per-role filter removed so badge counts match the
        // now-unfiltered Alert Center page.
        if (a.alert_type === "placement_approval") {
          return functionalRole === "home_director" || functionalRole === "executive_director";
        }
        return true;
      });
    },
    staleTime: 5000,
  });

  // Compute finance alert count
  let financeCount = 0;
  if (category === "finance" && financeData) {
    const overdueInvoices = financeData.invoices.filter(inv => {
      if (inv.status === "paid" || inv.status === "void") return false;
      if (!inv.due_date) return false;
      return differenceInDays(today, parseISO(inv.due_date)) > 0;
    });
    const uncoded = financeData.transactions.filter(t => t.status === "pending_coding");
    const missingReceipts = financeData.transactions.filter(t => t.status === "coded" && !t.receipt_url);
    const staleCases = financeData.collections.filter(c => {
      if (c.status === "closed" || c.status === "resolved") return false;
      if (!c.last_attempt_date) return true;
      return differenceInDays(today, parseISO(c.last_attempt_date)) >= 7;
    });
    financeCount = overdueInvoices.length + uncoded.length + missingReceipts.length + staleCases.length;
  }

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