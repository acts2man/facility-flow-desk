import React, { useState, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/PageHeader";
import { ClipboardList, DollarSign, AlertTriangle, Clock, ArrowLeft } from "lucide-react";
import CollectionCaseList from "@/components/collections/CollectionCaseList";
import CollectionCaseDetail from "@/components/collections/CollectionCaseDetail";
import CollectorPerformance from "@/pages/CollectorPerformance";
import MastercareRemittanceImport from "@/components/collections/MastercareRemittanceImport";
import MastercareRemittanceReview from "@/components/collections/MastercareRemittanceReview";
import TodayWorklist from "@/components/collections/TodayWorklist";
import ArrangementsList from "@/components/collections/ArrangementsList";
import { splitCasesByDueness } from "@/lib/collectionsAging";
import { useCollectionsWorklist } from "@/hooks/useCollectionsWorklist";

/**
 * Collections Workspace
 *
 * The default view is "Today in collections" — the daily worklist the DATABASE
 * built. `build_collections_worklist()` runs the per-track ladders in Postgres
 * and writes today's work to `collections_worklist_item`; the screen reads those
 * rows and renders them. Nothing is scored on the client, and there is no
 * fallback: an empty sweep means "You're done for the day."
 *
 * That worklist has two views, toggled in the query string (`?group=flat`):
 * grouped by RECIPIENT (the default, from `get_collections_worklist_groups()`,
 * because collections work is done per recipient rather than per resident), and
 * the flat list in the sweep's own section order. Filters and sort also live in
 * the query string so a refresh or a shared link reproduces the view.
 *
 * The previous full case grid is NOT deleted — it is the "View all cases" view
 * (?view=all), still the two-pane list + detail workspace, and it remains the
 * place to go for a case that is not on today's list, for filtering by aging or
 * priority, and for anything the worklist deliberately holds back.
 *
 * The ARRANGEMENTS tab (?tab=arrangements) lists everyone we have agreed
 * something with — of what kind, what was agreed, this period's status and, for
 * a pay-down, how many months it will take to clear. A case on a current
 * arrangement is absent from the worklist entirely (the sweep stands it down via
 * `collections_case_stood_down()`), which is the point: it stops being chased.
 * That is exactly why it needs somewhere to be visible, or an arrangement is
 * simply an account nobody looks at any more.
 *
 * The four collections REPORTS in Financial Reports (Collections Activity,
 * Follow-Up Required, Promise to Pay, Broken Promises) are untouched.
 */
export default function FinanceCollections() {
  // Tab state synced to the ?tab= query param so search can deep-link straight
  // to the merged Collector Performance view (/finance-collections?tab=performance),
  // to the weekly MasterCare remittance import (/finance-collections?tab=remittance),
  // or to the review queue for the lines it could not match
  // (/finance-collections?tab=remittance-review).
  const [searchParams, setSearchParams] = useSearchParams();
  const TABS = ["arrangements", "performance", "remittance", "remittance-review"];
  const activeTab = TABS.includes(searchParams.get("tab")) ? searchParams.get("tab") : "worklist";
  const setActiveTab = (val) => {
    const next = new URLSearchParams(searchParams);
    if (val === "worklist") next.delete("tab");
    else next.set("tab", val);
    next.delete("view");
    setSearchParams(next, { replace: true });
  };

  // ?view=all switches the worklist tab to the legacy full case grid. Kept in
  // the URL so it survives a refresh and can be linked to.
  const legacyView = searchParams.get("view") === "all";
  const setLegacyView = (on) => {
    const next = new URLSearchParams(searchParams);
    if (on) next.set("view", "all");
    else next.delete("view");
    setSearchParams(next, { replace: true });
  };

  const {
    today,
    isLoading,
    error,
    openCases,
    allPTPs,
    ptpsByCase,
    residentMap,
    facilityMap,
    llcByCode,
    cadenceConfigured,
    isMastercareDay,
    items,
    sections,
    progress,
    completedItems,
    deferredItems,
    hasRowsToday,
    groups,
    groupByItemId,
    ungroupedItems,
    groupDuplicatesDropped,
    groupsError,
    markDone,
    closeWithReason,
    markOpen,
    markDoneForCases,
    completionError,
  } = useCollectionsWorklist();

  // ── Selection state (legacy grid only) ───────────────────────────────────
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
    <div className="flex flex-col h-[calc(100vh-4rem)] max-md:h-auto max-md:-mx-4 max-md:-mt-4">
      <div className="px-4 pt-4 pb-2 shrink-0">
        <PageHeader
          title="Collections"
          description="Daily worklist for managing collection cases — log contacts, record promises to pay, and track follow-ups."
        />
        <Tabs value={activeTab} onValueChange={setActiveTab} className="mt-3 flex items-center gap-3 flex-wrap">
          <TabsList>
            <TabsTrigger value="worklist">Worklist</TabsTrigger>
            <TabsTrigger value="arrangements">Arrangements</TabsTrigger>
            <TabsTrigger value="performance">Performance</TabsTrigger>
            <TabsTrigger value="remittance">Remittance</TabsTrigger>
            <TabsTrigger value="remittance-review">Remittance Review</TabsTrigger>
          </TabsList>
          <Link
            to="/collector-report"
            className="text-sm font-medium text-primary hover:underline"
          >
            Collector Report (printable)
          </Link>
        </Tabs>
      </div>

      {activeTab === "arrangements" ? (
        <div className="flex-1 min-h-0 overflow-auto px-4 pb-6 max-md:overflow-visible">
          <ArrangementsList />
        </div>
      ) : activeTab === "performance" ? (
        <div className="flex-1 min-h-0 overflow-auto px-4 pb-6 max-md:overflow-visible">
          <CollectorPerformance />
        </div>
      ) : activeTab === "remittance" ? (
        <div className="flex-1 min-h-0 overflow-auto px-4 pb-6 max-md:overflow-visible">
          <MastercareRemittanceImport />
        </div>
      ) : activeTab === "remittance-review" ? (
        <div className="flex-1 min-h-0 overflow-auto px-4 pb-6 max-md:overflow-visible">
          <MastercareRemittanceReview />
        </div>
      ) : legacyView ? (
      <>
      {/* ── Legacy full case grid ─────────────────────────────────────────── */}
      <div className="px-4 pb-2 shrink-0">
        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setLegacyView(false)}>
          <ArrowLeft className="w-3.5 h-3.5 mr-1.5" />Back to today's worklist
        </Button>
      </div>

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
                <p className="text-2xl font-bold mt-0.5 break-words max-md:text-lg">{money(kpis.pastDueBalance)}</p>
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
      {/* Phones show ONE pane at a time: the case list, or the chosen case
          with a back link to the list. */}
      <div className="flex-1 min-h-0 flex border-t mx-4 rounded-md overflow-hidden border max-md:min-h-[70vh]">
        {/* Left rail */}
        <div className={`w-80 border-r bg-background shrink-0 flex flex-col max-md:w-full max-md:border-r-0 ${selectedCase ? "max-md:hidden" : ""}`}>
          {isLoading ? (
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
        <div className={`flex-1 bg-muted/10 flex flex-col min-w-0 ${selectedCase ? "" : "max-md:hidden"}`}>
          {selectedCase ? (
            <>
            <button
              type="button"
              onClick={() => setSelectedCaseId(null)}
              className="md:hidden inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-primary border-b bg-background"
            >
              <ArrowLeft className="w-4 h-4" />All cases
            </button>
            <CollectionCaseDetail collectionCase={selectedCase} resident={selectedResident} />
            </>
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
      ) : (
      /* ── Today in collections (default) ──────────────────────────────────── */
      <div className="flex-1 min-h-0 overflow-auto px-4 pb-6 max-md:overflow-visible">
        <div className="flex justify-end pb-2">
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setLegacyView(true)}>
            View all cases
          </Button>
        </div>

        {error ? (
          <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            Could not load the worklist: {error.message}
          </div>
        ) : isLoading ? (
          <div className="flex justify-center py-16">
            <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : (
          <TodayWorklist
            today={today}
            items={items}
            sections={sections}
            progress={progress}
            completedItems={completedItems}
            deferredItems={deferredItems}
            hasRowsToday={hasRowsToday}
            groups={groups}
            groupByItemId={groupByItemId}
            ungroupedItems={ungroupedItems}
            groupDuplicatesDropped={groupDuplicatesDropped}
            groupsError={groupsError}
            facilityMap={facilityMap}
            llcByCode={llcByCode}
            cadenceConfigured={cadenceConfigured}
            isMastercareDay={isMastercareDay}
            markDone={markDone}
            closeWithReason={closeWithReason}
            markOpen={markOpen}
            markDoneForCases={markDoneForCases}
            completionError={completionError}
            onViewAllCases={() => setLegacyView(true)}
          />
        )}
      </div>
      )}
    </div>
  );
}
