import React, { useState, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import PageHeader from "@/components/PageHeader";
import { ClipboardList, DollarSign, AlertTriangle, Clock } from "lucide-react";
import CollectionCaseList from "@/components/collections/CollectionCaseList";
import CollectionCaseDetail from "@/components/collections/CollectionCaseDetail";
import CollectorPerformance from "@/pages/CollectorPerformance";
import MastercareRemittanceImport from "@/components/collections/MastercareRemittanceImport";
import MastercareRemittanceReview from "@/components/collections/MastercareRemittanceReview";
import { splitCasesByDueness } from "@/lib/collectionsAging";

/**
 * Collections Workspace
 *
 * Operator-facing daily worklist for the accounting manager. Replaces the
 * previous redirect-to-FinanceReports stub. The four collections REPORTS in
 * Financial Reports (Collections Activity, Follow-Up Required, Promise to Pay,
 * Broken Promises) are untouched.
 *
 * Layout: KPI row across the top, two-pane workspace below (case list on
 * the left, selected case detail on the right). All non-closed cases load
 * into the left rail; default sort surfaces follow-ups due / overdue first,
 * then broken PTPs, then never-contacted, then most-aged.
 */
export default function FinanceCollections() {
  const today = format(new Date(), "yyyy-MM-dd");

  // Tab state synced to the ?tab= query param so search can deep-link straight
  // to the merged Collector Performance view (/finance-collections?tab=performance),
  // to the weekly MasterCare remittance import (/finance-collections?tab=remittance),
  // or to the review queue for the lines it could not match
  // (/finance-collections?tab=remittance-review).
  const [searchParams, setSearchParams] = useSearchParams();
  const TABS = ["performance", "remittance", "remittance-review"];
  const activeTab = TABS.includes(searchParams.get("tab")) ? searchParams.get("tab") : "worklist";
  const setActiveTab = (val) => {
    const next = new URLSearchParams(searchParams);
    if (val === "worklist") next.delete("tab");
    else next.set("tab", val);
    setSearchParams(next, { replace: true });
  };

  // ── Core data ────────────────────────────────────────────────────────────
  const { data: allCases = [], isLoading: casesLoading } = useQuery({
    queryKey: ["collection-cases", "all"],
    queryFn: () => base44.entities.CollectionCase.filter({}, "-last_activity_at", 500),
    staleTime: 30_000,
    // Layered live-refresh: window-focus is already globally enabled in
    // src/lib/query-client.js. This adds a 60s background poll that runs
    // only while the tab is focused — combined with staleTime gating, most
    // polls become silent no-ops, so the API load is minimal. The poll is
    // the safety net; mutation invalidation from the payment dialogs is
    // the primary refresh trigger.
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

  const openCases = useMemo(() => allCases.filter(c => c.status !== "closed"), [allCases]);

  // Resolve resident names for the rail + detail header
  const residentIds = useMemo(
    () => Array.from(new Set(openCases.map(c => c.resident_id).filter(Boolean))),
    [openCases]
  );
  const { data: residentList = [] } = useQuery({
    queryKey: ["collections-residents", residentIds.length],
    queryFn: async () => {
      if (residentIds.length === 0) return [];
      return base44.entities.Resident.filter({ id: { $in: residentIds } });
    },
    enabled: residentIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  const residentMap = useMemo(
    () => Object.fromEntries(residentList.map(r => [r.id, r])),
    [residentList]
  );

  // PTPs across all open cases — used for "broken PTP" sort/filter and KPI
  const { data: allPTPs = [] } = useQuery({
    queryKey: ["all-ptps"],
    queryFn: () => base44.entities.PromiseToPay.list("-promise_date", 1000),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const ptpsByCase = useMemo(() => {
    const map = {};
    for (const p of allPTPs) {
      if (!p.collection_case_id) continue;
      if (!map[p.collection_case_id]) map[p.collection_case_id] = [];
      map[p.collection_case_id].push(p);
    }
    return map;
  }, [allPTPs]);

  // ── Selection state ──────────────────────────────────────────────────────
  const [selectedCaseId, setSelectedCaseId] = useState(null);
  const selectedCase = useMemo(
    () => openCases.find(c => c.id === selectedCaseId) || null,
    [openCases, selectedCaseId]
  );
  const selectedResident = selectedCase ? residentMap[selectedCase.resident_id] : null;

  // ── KPIs ─────────────────────────────────────────────────────────────────
  // Past-due and not-yet-due money are reported separately. A single "total
  // balance" that mixes cases whose aging_bucket is 'current' (nothing actually
  // past due yet) with genuinely delinquent cases overstates collectible AR, so
  // the headline figures are past-due only and the 'current' side is sub-text.
  const kpis = useMemo(() => {
    const split = splitCasesByDueness(openCases);
    const brokenPTPs = allPTPs.filter(p => p.status === "broken").length;
    const followUpsDue = openCases.filter(c => c.next_follow_up_date && c.next_follow_up_date <= today).length;
    return {
      pastDueCases: split.pastDueCount,
      notYetDueCases: split.notYetDueCount,
      pastDueBalance: split.pastDueBalance,
      notYetDueBalance: split.notYetDueBalance,
      brokenPTPs,
      followUpsDue,
    };
  }, [openCases, allPTPs, today]);

  const money = (n) => `$${(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <div className="flex flex-col h-[calc(100vh-4rem)]">
      <div className="px-4 pt-4 pb-2 shrink-0">
        <PageHeader
          title="Collections"
          description="Daily worklist for managing collection cases — log contacts, record promises to pay, and track follow-ups."
        />
        <Tabs value={activeTab} onValueChange={setActiveTab} className="mt-3">
          <TabsList>
            <TabsTrigger value="worklist">Worklist</TabsTrigger>
            <TabsTrigger value="performance">Performance</TabsTrigger>
            <TabsTrigger value="remittance">Remittance</TabsTrigger>
            <TabsTrigger value="remittance-review">Remittance Review</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {activeTab === "performance" ? (
        <div className="flex-1 min-h-0 overflow-auto px-4 pb-6">
          <CollectorPerformance />
        </div>
      ) : activeTab === "remittance" ? (
        <div className="flex-1 min-h-0 overflow-auto px-4 pb-6">
          <MastercareRemittanceImport />
        </div>
      ) : activeTab === "remittance-review" ? (
        <div className="flex-1 min-h-0 overflow-auto px-4 pb-6">
          <MastercareRemittanceReview />
        </div>
      ) : (
      <>
      {/* KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 px-4 mb-4 shrink-0">
        <Card>
          <CardContent className="p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">Open Cases (Past Due)</p>
                <p className="text-2xl font-bold mt-0.5">{kpis.pastDueCases}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  + {kpis.notYetDueCases} not yet due
                </p>
              </div>
              <ClipboardList className="w-7 h-7 text-primary/30 shrink-0" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">Past Due Balance</p>
                <p className="text-2xl font-bold mt-0.5 break-words">{money(kpis.pastDueBalance)}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5 break-words">
                  {money(kpis.notYetDueBalance)} not yet due
                </p>
              </div>
              <DollarSign className="w-7 h-7 text-orange-500/30 shrink-0" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">Broken PTPs</p>
                <p className={`text-2xl font-bold mt-0.5 ${kpis.brokenPTPs > 0 ? "text-red-600" : ""}`}>{kpis.brokenPTPs}</p>
              </div>
              <AlertTriangle className={`w-7 h-7 shrink-0 ${kpis.brokenPTPs > 0 ? "text-red-500/40" : "text-red-500/20"}`} />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">Follow-Ups Due</p>
                <p className={`text-2xl font-bold mt-0.5 ${kpis.followUpsDue > 0 ? "text-amber-700" : ""}`}>{kpis.followUpsDue}</p>
              </div>
              <Clock className={`w-7 h-7 shrink-0 ${kpis.followUpsDue > 0 ? "text-amber-500/40" : "text-amber-500/20"}`} />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Two-pane workspace */}
      <div className="flex-1 min-h-0 flex border-t mx-4 rounded-md overflow-hidden border">
        {/* Left rail */}
        <div className="w-80 border-r bg-background shrink-0 flex flex-col">
          {casesLoading ? (
            <div className="flex justify-center py-8">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            <CollectionCaseList
              cases={openCases}
              residentMap={residentMap}
              ptpsByCase={ptpsByCase}
              selectedCaseId={selectedCaseId}
              onSelectCase={setSelectedCaseId}
            />
          )}
        </div>

        {/* Right panel */}
        <div className="flex-1 bg-muted/10 flex flex-col min-w-0">
          {selectedCase ? (
            <CollectionCaseDetail collectionCase={selectedCase} resident={selectedResident} />
          ) : (
            <div className="flex flex-col items-center justify-center h-full text-center p-8">
              <ClipboardList className="w-10 h-10 text-muted-foreground/30 mb-3" />
              <p className="text-sm font-medium text-muted-foreground">Select a case to begin</p>
              <p className="text-xs text-muted-foreground mt-1 max-w-sm">
                Pick a case from the list on the left to view its invoices, log a contact, add a promise to pay, or escalate.
              </p>
            </div>
          )}
        </div>
      </div>
      </>
      )}
    </div>
  );
}
