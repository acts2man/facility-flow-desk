import { listAll } from "@/lib/paginatedFetch";
import { isMissingReceipt } from "@/lib/receiptRequired";
import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useNavigate, useSearchParams } from "react-router-dom";
import { parseISO, differenceInDays } from "date-fns";
import { AlertTriangle, AlertCircle, Info, CheckCircle2, FileX, Code2, Clock, Trash2, Wallet, HeartPulse, User } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import PageHeader from "@/components/PageHeader";
import { useToast } from "@/components/ui/use-toast";
import { safeFormat } from "@/lib/financeUtils";
import { roleDisplayName } from "@/lib/permissions";
import CollectionCaseActionModal from "@/components/alerts/CollectionCaseActionModal";
import RevisedSbaResolveDialog from "@/components/alerts/RevisedSbaResolveDialog";
import { isSbaResolveAlertType } from "@/lib/revisedSba";
import {
  filterVisibleAlerts,
  canSeeAlertCategory,
  isRestrictedAlertRole,
} from "@/lib/alertVisibility";

const SEVERITY_CONFIG = {
  critical: { icon: AlertCircle, color: "text-red-600", bg: "bg-red-50", badge: "bg-red-100 text-red-700" },
  warning: { icon: AlertTriangle, color: "text-yellow-600", bg: "bg-yellow-50", badge: "bg-yellow-100 text-yellow-700" },
  info: { icon: Info, color: "text-blue-600", bg: "bg-blue-50", badge: "bg-blue-100 text-blue-700" },
};

const CATEGORY_LABELS = {
  billing: "Billing",
  compliance: "Compliance",
  insurance: "Insurance",
  placement: "Placement",
  system: "System",
  finance: "Finance",
  task: "Tasks",
};

const fmt = (n) => "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2 });

export default function AlertCenter() {
  const { user, functionalRole } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const isAdmin = user?.role === "admin";
  const today = new Date();
  const [searchParams] = useSearchParams();

  const [filterCategory, setFilterCategory] = useState(() => searchParams.get("category") || "all");
  const [showResolved, setShowResolved] = useState(false);
  const [filterSeverity, setFilterSeverity] = useState("all");
  const [collectionModalOpen, setCollectionModalOpen] = useState(false);
  const [selectedCollectionCase, setSelectedCollectionCase] = useState(null);
  const [confirmResolveOpen, setConfirmResolveOpen] = useState(false);
  const [pendingResolveAlert, setPendingResolveAlert] = useState(null);
  const [confirmClearAllOpen, setConfirmClearAllOpen] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  // 'revised_sba_needed' can't be closed by stamping resolved_at alone — see
  // openResolveFlow below.
  const [revisedSbaOpen, setRevisedSbaOpen] = useState(false);
  const [revisedSbaAlert, setRevisedSbaAlert] = useState(null);

  // Sync URL param with filter state. A restricted role (Home Director / Team
  // Lead) can never land on a hidden category (billing / finance / placement) —
  // e.g. a bookmarked /alerts?category=finance — so coerce those to "all".
  React.useEffect(() => {
    const categoryParam = searchParams.get("category") || "all";
    if (categoryParam !== "all" && !canSeeAlertCategory(functionalRole, categoryParam)) {
      setFilterCategory("all");
      return;
    }
    setFilterCategory(categoryParam);
  }, [searchParams, functionalRole]);

  // Fetch all system alerts (raw). All visibility rules — task-assignee scope,
  // admin short-circuit, placement_approval gate, and the Home Director / Team
  // Lead trim — are applied AFTER merge via filterVisibleAlerts (see visibleAlerts
  // below), the same helper AlertBadge uses so counts and list agree.
  const { data: systemAlerts = [], isLoading: systemAlertsLoading } = useQuery({
    queryKey: ["system-alerts-full"],
    queryFn: async () => listAll("SystemAlert", "-triggered_at"),
    staleTime: 15000,
  });

  // Fetch finance data for Finance Alerts category. The whole finance branch is
  // suppressed for restricted roles (Home Director / Team Lead), so skip these
  // fetches for them entirely (STEP 1).
  const financeEnabled = !isRestrictedAlertRole(functionalRole);
  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "all"],
    enabled: financeEnabled,
    queryFn: () => listAll("AccountingInvoice", "-date"),
  });
  const { data: transactions = [] } = useQuery({
    queryKey: ["bank-transactions", "all"],
    enabled: financeEnabled,
    queryFn: () => listAll("BankTransaction", ""),
  });
  const { data: collectionCases = [] } = useQuery({
    queryKey: ["collection-cases", "all"],
    enabled: financeEnabled,
    queryFn: () => base44.entities.CollectionCase.list("-created_date", 500),
  });

  // Fetch residents for name resolution
  const { data: residents = [], isLoading: residentsLoading } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  // Fetch billing profiles and payer aliases for recuperative tracking
  const { data: billingProfiles = [], isLoading: billingProfilesLoading } = useQuery({
    queryKey: ["billing-profiles-all"],
    queryFn: () => listAll("BillingProfile", ""),
  });

  const isLoading = systemAlertsLoading || residentsLoading || billingProfilesLoading;

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("", 500),
  });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);

  // Compute recuperative tracking alerts
  const recuperativeAlerts = useMemo(() => {
    const alerts = [];
    billingProfiles.forEach(profile => {
      if (!profile.payer_alias_id) return;
      const payer = payerAliases.find(p => p.id === profile.payer_alias_id);
      const isRecup = payer?.canonical?.toLowerCase().includes("recuperative");
      if (!isRecup) return;
      if (profile.status !== "active" || profile.recoup_start_date) return;
      
      const startDate = parseISO(profile.start_date);
      const daysSinceStart = differenceInDays(today, startDate);
      if (daysSinceStart >= 90) {
        const resident = residentMap[profile.resident_id];
        alerts.push({
          id: `recup-${profile.id}`,
          title: resident ? `${resident.first_name} ${resident.last_name} — MC Recup 90+ days` : "MC Recup 90+ days",
          description: resident ? `${daysSinceStart} days since recuperative start. Plan transition to Long-Term or discharge.` : "",
          severity: "critical",
          alert_domain: "billing",
          resident_id: profile.resident_id,
          triggered_at: new Date().toISOString(),
          isRecuperativeTracking: true,
        });
      }
    });
    return alerts;
  }, [billingProfiles, residentMap, today]);

  // Merge recuperative tracking alerts with system alerts, then apply the shared
  // visibility rules once, over the merged set. The computed recuperative alerts
  // carry alert_domain "billing", so for a restricted role they fall under the
  // hidden-category rule and drop out here exactly like stored billing rows.
  const allAlerts = useMemo(() => [...systemAlerts, ...recuperativeAlerts], [systemAlerts, recuperativeAlerts]);
  const visibleAlerts = useMemo(
    () => filterVisibleAlerts(allAlerts, { functionalRole, userId: user?.id, isAdmin }),
    [allAlerts, functionalRole, user?.id, isAdmin],
  );

  // Compute finance alerts
  const overdueInvoices = useMemo(() =>
    invoices.filter(inv => {
      if (inv.status === "paid" || inv.status === "void") return false;
      if (!inv.due_date) return false;
      return differenceInDays(today, parseISO(inv.due_date)) > 0;
    }).sort((a, b) => (a.due_date || "").localeCompare(b.due_date || "")),
    [invoices]
  );

  const uncategorized = useMemo(() =>
    transactions.filter(t => t.status === "pending_coding"),
    [transactions]
  );

  const missingReceipts = useMemo(() =>
    transactions.filter(isMissingReceipt),
    [transactions]
  );

  const staleCases = useMemo(() =>
    collectionCases.filter(c => {
      if (c.status === "closed" || c.status === "resolved") return false;
      if (!c.last_attempt_date) return true;
      return differenceInDays(today, parseISO(c.last_attempt_date)) >= 7;
    }),
    [collectionCases]
  );

  const financeAlertCount = overdueInvoices.length + uncategorized.length + missingReceipts.length + staleCases.length;

  // Filter alerts — separate system alerts from finance alerts
  const filteredAlerts = useMemo(() => {
    let systemFiltered = showResolved
      ? visibleAlerts.filter(a => a.resolved_at)
      : visibleAlerts.filter(a => !a.resolved_at);

    if (filterCategory !== "all" && filterCategory !== "finance") {
      systemFiltered = systemFiltered.filter(a => a.alert_domain === filterCategory);
    }

    if (filterSeverity !== "all") {
      systemFiltered = systemFiltered.filter(a => a.severity === filterSeverity);
    }

    return systemFiltered.sort((a, b) => (b.triggered_at || "").localeCompare(a.triggered_at || ""));
  }, [visibleAlerts, showResolved, filterCategory, filterSeverity]);

  // What "Clear All" will and will not touch. 'revised_sba_needed' is carved
  // out (see handleClearAll) because a bulk stamp resolves it without the
  // document that actually closes it, so the confirm dialog has to say so up
  // front rather than silently under-delivering.
  const clearAllCounts = useMemo(() => {
    const visible = filteredAlerts.filter(a => !a.isRecuperativeTracking);
    const skipped = visible.filter(a => isSbaResolveAlertType(a.alert_type)).length;
    return { visible: visible.length, skipped, willClear: visible.length - skipped };
  }, [filteredAlerts]);

  // Summary counts — scoped to the active Category filter and the same
  // role-filtered set the list uses (visibleAlerts), so the cards match what's
  // shown below. Intentionally NOT filtered by the Severity selector or the
  // Open/Resolved view toggle: Critical/Warnings/Info always count OPEN alerts
  // in the category; Resolved Today always counts resolved-today in the category.
  const summaryData = useMemo(() => {
    const scope = filterCategory === "all"
      ? visibleAlerts
      : visibleAlerts.filter(a => a.alert_domain === filterCategory);
    const unresolvedAlerts = scope.filter(a => !a.resolved_at);
    const resolvedAlerts = scope.filter(a => a.resolved_at);

    return {
      critical: unresolvedAlerts.filter(a => a.severity === "critical").length,
      warning: unresolvedAlerts.filter(a => a.severity === "warning").length,
      info: unresolvedAlerts.filter(a => a.severity === "info").length,
      resolvedToday: resolvedAlerts.filter(a => new Date(a.resolved_at).toDateString() === new Date().toDateString()).length,
    };
  }, [visibleAlerts, filterCategory]);

  // Resolve alert mutation
  const resolveMutation = useMutation({
    mutationFn: (alertId) =>
      base44.entities.SystemAlert.update(alertId, {
        resolved_at: new Date().toISOString(),
        resolved_by: user?.email,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
      qc.invalidateQueries({ queryKey: ["system-alerts"] });
      toast({ title: "Alert resolved" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Signal value: the row should open the existing CollectionCaseActionModal
  // rather than navigate to a URL.
  const COLLECTIONS_MODAL = "__collections_modal__";

  // Resolve where an alert row should take the user. Returns the collections
  // modal signal, a URL string, or null (no destination). The per-type targets
  // below are copied verbatim from the previous handleResolveAlert routing so
  // existing deep-links are preserved exactly.
  const getAlertDestination = (alert) => {
    const t = alert.alert_type;

    if (t === 'collection_case_stale' || t === 'collection_overdue') return COLLECTIONS_MODAL;
    if (t === 'overdue_invoice' || (alert.alert_domain === 'billing' && alert.invoice_id)) {
      return `/residents/${alert.resident_id}?tab=billing`;
    }
    if (t === 'pending_activation') return `/activation/${alert.resident_id}`;
    if (t === 'pcp_bypass' || t === 'pcp_override') return `/residents/${alert.resident_id}#pcp-section`;
    if (t === 'recuperative_exceeded' || t === 'missing_billing_profile' || t === 'secondary_without_primary') {
      return `/residents/${alert.resident_id}?tab=billing`;
    }

    // Generic fallback: explicit action_url, else the resident record.
    let url = alert.action_url || (alert.resident_id ? `/residents/${alert.resident_id}` : null);
    // Append a tab when one isn't already encoded, so the deep-link lands on the
    // right resident tab (covers older alerts created without a ?tab=).
    if (url && !url.includes('?tab=')) {
      if (t === 'pcp_unknown_at_import') url += '?tab=transportation';
      else if (alert.alert_domain === 'compliance') url += '?tab=compliance';
      else if (alert.alert_domain === 'billing') url += '?tab=billing';
    }
    return url;
  };

  // Row click: deep-link to the source (or open the collections modal); fall
  // back to the mark-resolved confirm dialog when there's no destination.
  const onRowActivate = (alert) => {
    const dest = getAlertDestination(alert);
    if (dest === COLLECTIONS_MODAL) {
      const collectionCase = collectionCases.find(c => c.id === alert.context_key);
      if (collectionCase) {
        setSelectedCollectionCase(collectionCase);
        setCollectionModalOpen(true);
      }
      return;
    }
    if (dest) {
      navigate(dest);
      return;
    }
    openResolveFlow(alert);
  };

  const handleClearAll = async () => {
    setClearingAll(true);
    try {
      // Resolve (not delete) every unresolved system alert currently visible,
      // stamping resolved_at + resolved_by with the SAME values the single
      // Resolve action writes (resolveMutation), so bulk clears are attributed
      // to the covering user in the audit trail exactly like individual ones.
      //
      // 'revised_sba_needed' is EXCLUDED. It is re-derived nightly from the
      // resident record (see openResolveFlow), so a bulk stamp closes it with a
      // null resolved_notes and it comes straight back the next morning — the
      // exact loop this whole flow exists to stop. It has to go through the
      // dialog one at a time, because each one needs its own document.
      const visible = filteredAlerts.filter(a => !a.isRecuperativeTracking && !a.resolved_at);
      const skipped = visible.filter(a => isSbaResolveAlertType(a.alert_type));
      const toResolve = visible.filter(a => !isSbaResolveAlertType(a.alert_type));
      // allSettled, not all: the database refuses (42501) to let someone resolve an alert that is linked to a task
      // belonging to someone else, because resolving it cancels that task (migration 20261215065100). One refused
      // alert must not hide that the rest were cleared, so the refused ones are counted and left open.
      const results = await Promise.allSettled(toResolve.map(a => base44.entities.SystemAlert.update(a.id, {
        resolved_at: new Date().toISOString(),
        resolved_by: user?.email,
      })));
      const refused = results.filter(r => r.status === "rejected");
      const clearedCount = results.length - refused.length;
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
      qc.invalidateQueries({ queryKey: ["system-alerts"] });
      if (refused.length > 0 && clearedCount === 0) {
        // Nothing cleared: keep the old behaviour of showing the real error.
        throw refused[0].reason;
      }
      toast({ title: `Cleared ${clearedCount} alert${clearedCount !== 1 ? "s" : ""}` });
      if (refused.length > 0) {
        toast({
          title: `${refused.length} alert${refused.length !== 1 ? "s" : ""} left open`,
          description: "An alert linked to someone else's task can only be resolved by the person it is addressed to, or by someone who can see that task.",
        });
      }
      if (skipped.length > 0) {
        toast({
          title: `${skipped.length} revised SBA alert${skipped.length !== 1 ? "s" : ""} left open`,
          description: "A revised SBA alert closes only when the signed SBA is uploaded — resolve each one individually.",
        });
      }
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setClearingAll(false);
      setConfirmClearAllOpen(false);
    }
  };

  // Which Resolve experience an alert gets.
  //
  // Most alerts are pure bookkeeping: the condition that raised them is already
  // gone and stamping resolved_at is the whole job. 'revised_sba_needed' is
  // not. It is re-derived every morning by sync_revised_sba_alerts() from
  // `resident.sba_revised_for_move_in` vs the resident's last
  // move_history.move_in_date, so an alert resolved without updating the
  // resident comes straight back — which is exactly what staff have been
  // hitting. Route it to a dialog that links the signed revised SBA document to
  // the transfer on the resident first. Every other resolve surface must do the
  // same: handleClearAll excludes this type outright.
  const openResolveFlow = (alert) => {
    if (isSbaResolveAlertType(alert?.alert_type) && alert?.resident_id) {
      setRevisedSbaAlert(alert);
      setRevisedSbaOpen(true);
      return;
    }
    setPendingResolveAlert(alert);
    setConfirmResolveOpen(true);
  };

  const handleConfirmResolve = () => {
    if (pendingResolveAlert) {
      resolveMutation.mutate(pendingResolveAlert.id);
      setConfirmResolveOpen(false);
      setPendingResolveAlert(null);
    }
  };

  // Reusable: render a set of alerts as alert_type-grouped cards. Shared by the
  // default domain grouping and the billing-tab owner grouping so the card
  // markup lives in exactly one place. `keyPrefix` keeps React keys unique
  // across owner/domain groups; bgColors cycles off the LOCAL type-group index
  // (idx) so each group starts its color rotation cleanly.
  const renderTypeGroupCards = (alertsInGroup, keyPrefix) => {
    const typeGroups = alertsInGroup.reduce((acc, alert) => {
      const type = alert.alert_type || "uncategorized";
      if (!acc[type]) acc[type] = [];
      acc[type].push(alert);
      return acc;
    }, {});

    return Object.entries(typeGroups).map(([typeKey, typeAlerts], idx) => {
      const severityColor = typeAlerts.some(a => a.severity === "critical")
        ? { icon: AlertCircle, color: "red" }
        : typeAlerts.some(a => a.severity === "warning")
          ? { icon: AlertTriangle, color: "yellow" }
          : { icon: Info, color: "blue" };
      const IconComponent = severityColor.icon;
      const typeLabel = typeKey.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());

      const bgColors = ["bg-purple-50", "bg-blue-50", "bg-amber-50", "bg-orange-50", "bg-green-50", "bg-pink-50"];
      const bgColor = bgColors[idx % bgColors.length];

      return (
        <Card key={`${keyPrefix}-${typeKey}`} className={bgColor}>
          <CardHeader className="pb-3">
            <div className="flex items-center gap-2">
              <IconComponent className={`w-4 h-4 text-${severityColor.color}-600`} />
              <CardTitle className="text-sm font-bold">{typeLabel}</CardTitle>
              <Badge className={`bg-${severityColor.color}-100 text-${severityColor.color}-700 border-0`}>
                {typeAlerts.length}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="space-y-1.5 max-h-[600px] overflow-y-auto">
              {typeAlerts.map((alert) => {
                const resident = alert.resident_id ? residentMap[alert.resident_id] : null;
                // Whole row deep-links to the source (getAlertDestination);
                // Resolve is a secondary action that opens the mark-resolved
                // confirm dialog — or, for alert types that need a record
                // change to actually close (revised_sba_needed), the dialog
                // openResolveFlow routes them to.
                return (
                  <div
                    key={alert.id || `recup-${alert.resident_id}`}
                    className="flex items-start justify-between py-2 px-3 rounded bg-muted hover:bg-muted/70 transition-colors cursor-pointer text-xs gap-2"
                    onClick={() => onRowActivate(alert)}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-semibold text-foreground hover:underline">{alert.title}</span>
                        <Badge className={`text-xs border-0 ${SEVERITY_CONFIG[alert.severity]?.badge || "bg-gray-100 text-gray-700"}`}>
                          {alert.severity}
                        </Badge>
                      </div>
                      {alert.description && (
                        <p className="text-muted-foreground mt-0.5 line-clamp-1">{alert.description}</p>
                      )}
                      {resident && (
                        <p className="text-muted-foreground mt-0.5">
                          {resident.first_name} {resident.last_name}
                        </p>
                      )}
                    </div>
                    {!showResolved && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6 text-[11px] flex-shrink-0"
                        onClick={(e) => {
                          // Resolve/dismiss only — never navigate. Stop the
                          // click from bubbling to the row's deep-link handler.
                          e.stopPropagation();
                          e.preventDefault();
                          openResolveFlow(alert);
                        }}
                        disabled={resolveMutation.isPending}
                      >
                        Resolve
                      </Button>
                    )}
                  </div>
                );
              })}

            </div>
          </CardContent>
        </Card>
      );
    });
  };

  // Group alerts by OWNER (assigned_role) as a new outer level, with the
  // alert_type sub-groups nested inside each owner. Applied to every category
  // tab (Billing, Compliance, Insurance, Placement, System, and "All Alerts");
  // only the separate Finance branch opts out. Returns ordered [ownerKey,
  // alerts] pairs; computed/recuperative alerts and any alert without an
  // assigned_role fall under the "__unassigned__" bucket, which always sorts
  // last.
  const UNASSIGNED_OWNER = "__unassigned__";
  const groupAlertsByOwner = (alerts) => {
    const byOwner = alerts.reduce((acc, alert) => {
      const owner = alert.assigned_role || UNASSIGNED_OWNER;
      if (!acc[owner]) acc[owner] = [];
      acc[owner].push(alert);
      return acc;
    }, {});
    return Object.entries(byOwner).sort(([a], [b]) => {
      if (a === UNASSIGNED_OWNER) return 1;
      if (b === UNASSIGNED_OWNER) return -1;
      return roleDisplayName(a).localeCompare(roleDisplayName(b));
    });
  };

  // Per-owner visual treatment for the owner group header, shared across every
  // category tab. Accountant = blue accent, RSC = amber; every other owner
  // (Home Director / Executive Director / Unassigned, plus any owner surfaced by
  // the non-billing tabs) falls back to a neutral gray built from shadcn theme
  // tokens so the icon chip, count pill, and underline all stay readable in both
  // light and dark mode. The blue/amber accents use the two hardcoded hex pairs
  // specified for the design; neutral uses CSS variables.
  // Icons are lucide (the codebase's icon system) chosen to match the intent of
  // the requested Tabler glyphs (user-dollar → Wallet, clipboard-heart →
  // HeartPulse, user → User).
  const ownerHeaderStyle = (ownerKey) => {
    if (ownerKey === "accounting_manager") {
      return {
        icon: Wallet,
        chipBg: "#E6F1FB", iconColor: "#185FA5",
        pillBg: "#E6F1FB", pillText: "#185FA5",
        underline: "#185FA5",
      };
    }
    if (ownerKey === "resident_services_coordinator") {
      return {
        icon: HeartPulse,
        chipBg: "#FAEEDA", iconColor: "#854F0B",
        pillBg: "#FAEEDA", pillText: "#854F0B",
        underline: "#EF9F27",
      };
    }
    return {
      icon: User,
      chipBg: "hsl(var(--muted))", iconColor: "hsl(var(--muted-foreground))",
      pillBg: "hsl(var(--muted))", pillText: "hsl(var(--muted-foreground))",
      underline: "hsl(var(--border))",
    };
  };

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Alert Center"
        description={showResolved ? "Resolved alerts" : "Open unresolved alerts"}
      >
        {!showResolved && filterCategory !== "finance" && filteredAlerts.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="text-destructive border-destructive/40 hover:bg-destructive/10 gap-1.5"
            onClick={() => setConfirmClearAllOpen(true)}
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear All
          </Button>
        )}
      </PageHeader>

      {/* Summary Cards */}
      <div className="grid grid-cols-4 gap-4 mb-6 max-md:grid-cols-2">
        <Card>
          <CardContent className="pt-6">
            <div className="text-center">
              <p className="text-3xl font-bold text-red-600">{summaryData.critical}</p>
              <p className="text-xs text-muted-foreground mt-1">Critical</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-center">
              <p className="text-3xl font-bold text-yellow-600">{summaryData.warning}</p>
              <p className="text-xs text-muted-foreground mt-1">Warnings</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-center">
              <p className="text-3xl font-bold text-blue-600">{summaryData.info}</p>
              <p className="text-xs text-muted-foreground mt-1">Info</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-center">
              <p className="text-3xl font-bold text-emerald-600">{summaryData.resolvedToday}</p>
              <p className="text-xs text-muted-foreground mt-1">Resolved Today</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filter Bar */}
      <Card className="mb-6 p-4">
        <div className="flex flex-wrap gap-3 items-center">
          <div className="flex items-center gap-2">
            <label className="text-sm font-medium">View:</label>
            <Button
              size="sm"
              variant={showResolved ? "outline" : "default"}
              onClick={() => setShowResolved(false)}
              className="h-8"
            >
              Open
            </Button>
            <Button
              size="sm"
              variant={showResolved ? "default" : "outline"}
              onClick={() => setShowResolved(true)}
              className="h-8"
            >
              Resolved
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-sm font-medium">Category:</label>
            <Select value={filterCategory} onValueChange={setFilterCategory}>
              <SelectTrigger className="w-32 h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {/* Categories hidden entirely for Home Director / Team Lead
                    (billing / finance / placement) are dropped from the picker
                    too — see canSeeAlertCategory (STEP 1). */}
                {canSeeAlertCategory(functionalRole, "billing") && <SelectItem value="billing">Billing</SelectItem>}
                {canSeeAlertCategory(functionalRole, "finance") && <SelectItem value="finance">Finance</SelectItem>}
                <SelectItem value="compliance">Compliance</SelectItem>
                <SelectItem value="insurance">Insurance</SelectItem>
                {canSeeAlertCategory(functionalRole, "placement") && <SelectItem value="placement">Placement</SelectItem>}
                <SelectItem value="system">System</SelectItem>
                <SelectItem value="task">Tasks</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-sm font-medium">Severity:</label>
            <Select value={filterSeverity} onValueChange={setFilterSeverity}>
              <SelectTrigger className="w-32 h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
                <SelectItem value="warning">Warning</SelectItem>
                <SelectItem value="info">Info</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </Card>

      {/* Alerts List */}
      {filterCategory === "finance" && canSeeAlertCategory(functionalRole, "finance") ? (
        // Finance alerts grouped by category (from FinanceAlerts page)
        <div className="space-y-4">
          {overdueInvoices.length === 0 && uncategorized.length === 0 && missingReceipts.length === 0 && staleCases.length === 0 ? (
            <Card className="border-emerald-200 bg-emerald-50">
              <CardContent className="p-6 text-center">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2" />
                <p className="text-sm font-semibold text-emerald-700">All clear — no open alerts</p>
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Stale Collection Cases */}
              {staleCases.length > 0 && (
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Clock className="w-4 h-4 text-purple-600" />
                        <CardTitle className="text-sm font-semibold">Collection Cases — No Attempt in 7+ Days</CardTitle>
                        <Badge className="bg-purple-100 text-purple-700 border-0">{staleCases.length}</Badge>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-0">
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {staleCases.slice(0, 15).map(c => {
                        const resident = residentMap[c.resident_id];
                        const daysSince = c.last_attempt_date ? differenceInDays(today, parseISO(c.last_attempt_date)) : null;
                        return (
                          <div key={c.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-purple-50 text-xs cursor-pointer hover:bg-purple-100 transition-colors" onClick={() => navigate(`/residents/${c.resident_id}?tab=billing`)}>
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
                  </CardContent>
                </Card>
              )}

              {/* Overdue Invoices */}
              {overdueInvoices.length > 0 && (
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-red-600" />
                      <CardTitle className="text-sm font-semibold">Overdue Invoices</CardTitle>
                      <Badge className="bg-red-100 text-red-700 border-0">{overdueInvoices.length}</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-0">
                    <div className="space-y-1.5 max-h-64 overflow-y-auto">
                      {overdueInvoices.slice(0, 20).map(inv => {
                        const daysOverdue = differenceInDays(today, parseISO(inv.due_date));
                        const resident = residentMap[inv.resident_id];
                        return (
                          <div key={inv.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-red-50 text-xs cursor-pointer hover:bg-red-100 transition-colors" onClick={() => navigate(`/residents/${inv.resident_id}?tab=billing`)}>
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
                  </CardContent>
                </Card>
              )}

              {/* Uncategorized Transactions */}
              {uncategorized.length > 0 && (
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center gap-2">
                      <Code2 className="w-4 h-4 text-amber-600" />
                      <CardTitle className="text-sm font-semibold">Uncategorized Transactions</CardTitle>
                      <Badge className="bg-amber-100 text-amber-700 border-0">{uncategorized.length}</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-0">
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {uncategorized.slice(0, 15).map(t => (
                        <div key={t.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-amber-50 text-xs cursor-pointer hover:bg-amber-100 transition-colors" onClick={() => navigate("/expense-coding")}>
                          <div>
                            <span className="font-medium">{t.vendor_name || t.description?.slice(0, 40)}</span>
                            <span className="text-muted-foreground ml-2">{safeFormat(t.transaction_date)}</span>
                          </div>
                          <span className="font-semibold">{fmt(t.amount)}</span>
                        </div>
                      ))}
                      {uncategorized.length > 15 && <p className="text-xs text-muted-foreground text-center pt-1">+ {uncategorized.length - 15} more</p>}
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Missing Receipts */}
              {missingReceipts.length > 0 && (
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center gap-2">
                      <FileX className="w-4 h-4 text-orange-600" />
                      <CardTitle className="text-sm font-semibold">Missing Receipts (coded transactions)</CardTitle>
                      <Badge className="bg-orange-100 text-orange-700 border-0">{missingReceipts.length}</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-0">
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {missingReceipts.slice(0, 15).map(t => (
                        <div key={t.id} className="flex items-center justify-between py-1.5 px-2 rounded bg-orange-50 text-xs cursor-pointer hover:bg-orange-100 transition-colors" onClick={() => navigate("/coded-transactions")}>
                          <div>
                            <span className="font-medium">{t.vendor_name || t.description?.slice(0, 40)}</span>
                            <span className="text-muted-foreground ml-2">{safeFormat(t.transaction_date)}</span>
                          </div>
                          <span className="font-semibold">{fmt(t.amount)}</span>
                        </div>
                      ))}
                      {missingReceipts.length > 15 && <p className="text-xs text-muted-foreground text-center pt-1">+ {missingReceipts.length - 15} more</p>}
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </div>
      ) : (
        // System alerts grouped by category
        <div className="space-y-4">
          {filteredAlerts.length === 0 ? (
            <Card className="border-emerald-200 bg-emerald-50">
              <CardContent className="p-6 text-center">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2" />
                <p className="text-sm font-semibold text-emerald-700">All clear — no open alerts</p>
              </CardContent>
            </Card>
          ) : (
            // All category tabs (Billing, Compliance, Insurance, Placement,
            // System, and the "All Alerts" view): OWNER → alert_type grouping
            // with a loud, color-coded owner header. Finance is handled by the
            // separate non-system_alert branch above and is unaffected. The
            // parent `space-y-4` provides the ~16px vertical separation between
            // one owner group and the next.
            groupAlertsByOwner(filteredAlerts).map(([ownerKey, ownerAlerts]) => {
              const oh = ownerHeaderStyle(ownerKey);
              const OwnerIcon = oh.icon;
              const ownerLabel = ownerKey === UNASSIGNED_OWNER ? "Unassigned" : roleDisplayName(ownerKey);
              return (
                <div key={`owner-${ownerKey}`}>
                  {/* Owner group header: icon chip + name + count pill, with a
                      2px colored underline separating it from its alerts. */}
                  <div
                    className="flex items-center gap-2.5"
                    style={{ paddingBottom: 10, marginBottom: 12, borderBottom: `2px solid ${oh.underline}` }}
                  >
                    <span
                      className="flex items-center justify-center flex-shrink-0"
                      style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: oh.chipBg, color: oh.iconColor }}
                    >
                      <OwnerIcon className="w-[18px] h-[18px]" />
                    </span>
                    <span style={{ fontSize: 16, fontWeight: 500, color: "hsl(var(--foreground))" }}>
                      {ownerLabel}
                    </span>
                    <span
                      className="font-semibold leading-none"
                      style={{ borderRadius: 20, padding: "2px 10px", fontSize: 12, backgroundColor: oh.pillBg, color: oh.pillText }}
                    >
                      {ownerAlerts.length}
                    </span>
                  </div>
                  {/* Existing alert_type sub-groups rendered under this owner. */}
                  <div className="space-y-4">
                    {renderTypeGroupCards(ownerAlerts, `owner-${ownerKey}`)}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Collection Case Modal */}
      <CollectionCaseActionModal
        open={collectionModalOpen}
        onOpenChange={setCollectionModalOpen}
        collectionCase={selectedCollectionCase}
        resident={selectedCollectionCase ? residentMap[selectedCollectionCase.resident_id] : null}
        outstandingBalance={selectedCollectionCase?.balance_due}
      />

      {/* Revised SBA — links the document on the resident, THEN resolves. */}
      <RevisedSbaResolveDialog
        open={revisedSbaOpen}
        // The alert is deliberately NOT cleared on close: Radix animates the
        // dialog out, and blanking it here would flash an empty body mid-exit.
        // openResolveFlow replaces it on the next open, and the dialog resets
        // its form off `open`.
        onOpenChange={setRevisedSbaOpen}
        alert={revisedSbaAlert}
        resident={revisedSbaAlert?.resident_id ? residentMap[revisedSbaAlert.resident_id] : null}
        userEmail={user?.email}
        onResolved={() => {
          qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
          qc.invalidateQueries({ queryKey: ["system-alerts"] });
          qc.invalidateQueries({ queryKey: ["residents"] });
          toast({ title: "Alert resolved" });
        }}
      />

      {/* Clear All Confirmation Dialog */}
      <Dialog open={confirmClearAllOpen} onOpenChange={setConfirmClearAllOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Clear All Alerts?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This will resolve {clearAllCounts.willClear} of the {clearAllCounts.visible} visible alerts and attribute them to you in the audit trail.
          </p>
          {clearAllCounts.skipped > 0 && (
            <p className="text-sm text-muted-foreground">
              {clearAllCounts.skipped} &ldquo;Revised SBA needed&rdquo; alert{clearAllCounts.skipped !== 1 ? "s" : ""} will
              be left open — each one closes only when the signed revised SBA is uploaded, so they
              have to be resolved individually.
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmClearAllOpen(false)}>Cancel</Button>
            <Button
              onClick={handleClearAll}
              disabled={clearingAll}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {clearingAll ? "Clearing…" : "Clear All"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirmation Dialog for Other Alert Types */}
      <Dialog open={confirmResolveOpen} onOpenChange={setConfirmResolveOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Mark Alert as Resolved?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {pendingResolveAlert?.title}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmResolveOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleConfirmResolve} className="bg-primary hover:bg-primary/90">
              Mark Resolved
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}