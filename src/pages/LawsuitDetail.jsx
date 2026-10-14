import React, { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, NotebookPen, MoveRight, Gavel, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { todayLA } from "@/lib/dateLA";
import { llcShortName } from "@/lib/llcLabel";
import { stageLabel, discoveryTurnLabel, isReviewOverdue, safeHttpUrl } from "@/lib/legalCases";
import { getCase, getCaseSummary, listStageEvents, listUpdates, listLlcs, listDocuments } from "@/lib/legalCasesData";
import StageTracker from "@/components/lawsuits/StageTracker";
import LogUpdateDialog from "@/components/lawsuits/LogUpdateDialog";
import { MoveStageDialog, ResolveDialog } from "@/components/lawsuits/CaseDialogs";
import { OverviewTab, UpdatesTab, MoneyTab, DocumentsTab } from "@/components/lawsuits/CaseTabs";
import { PartiesTab, CourtDatesTab } from "@/components/lawsuits/PartiesCourtDates";
import { useLegalAuthorLabel } from "@/components/lawsuits/useLegalAuthors";
import OurStrategyCard from "@/components/lawsuits/OurStrategyCard";

export default function LawsuitDetail() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const today = todayLA();
  const [tab, setTab] = useState(params.get("tab") || "updates");
  const [stageFilter, setStageFilter] = useState("all");
  const [logOpen, setLogOpen] = useState(params.get("log") === "1");
  const [moveOpen, setMoveOpen] = useState(false);
  const [resolveOpen, setResolveOpen] = useState(false);

  const { data: c, isLoading, error } = useQuery({ queryKey: ["lawsuit", id], queryFn: () => getCase(id) });
  const { data: summary } = useQuery({ queryKey: ["lawsuit", id, "summary"], queryFn: () => getCaseSummary(id) });
  const { data: events = [] } = useQuery({ queryKey: ["lawsuit", id, "events"], queryFn: () => listStageEvents(id) });
  const { data: updates = [] } = useQuery({ queryKey: ["lawsuit", id, "updates"], queryFn: () => listUpdates(id) });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs", "lawsuits"], queryFn: listLlcs, staleTime: 10 * 60 * 1000 });
  const llcByCode = useMemo(() => Object.fromEntries(llcs.map((l) => [l.llc_id, l])), [llcs]);
  const authorIds = useMemo(() => updates.map((u) => u.author_id), [updates]);
  const authorLabel = useLegalAuthorLabel(authorIds);
  // Documents need their own uploader ids; the tab passes them through the same hook.
  const docAuthorLabel = useLegalAuthorLabel(useDocAuthorIds(id));

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error) return <p className="text-sm text-red-600">{error.message}</p>;
  if (!c) return <p className="text-sm text-muted-foreground">Case not found.</p>;

  const resolved = c.stage === "resolved";
  const next = summary?.next_review_date;
  const courtUrl = safeHttpUrl(c.court_url);
  return (
    <div className="space-y-5">
      <Link to="/lawsuits" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="w-4 h-4" /> Lawsuits
      </Link>

      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          {c.case_number && (
            <p className="text-sm">
              <span className="text-muted-foreground">Case # </span>
              <span className="font-mono font-semibold tabular-nums select-all">{c.case_number}</span>
            </p>
          )}
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight break-words">{c.legal_name}</h1>
          <p className="text-sm text-muted-foreground">
            {c.nickname}{c.court ? ` · ${c.court}` : ""}
            {c.llc_id ? ` · ${llcShortName(c.llc_id, llcByCode)}` : ""}
          </p>
          {(c.judge || c.department || c.also_known_as || courtUrl) && (
            <p className="text-sm text-muted-foreground">
              {[c.judge && `Judge ${c.judge}`, c.department && `Dept. ${c.department}`, c.also_known_as && `Also known as ${c.also_known_as}`]
                .filter(Boolean).join(" · ")}
              {courtUrl && (
                <a href={courtUrl} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 ml-2 text-primary hover:underline">
                  Court case page <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </p>
          )}
          {(summary?.next_court_date || summary?.default_party_count > 0) && (
            <div className="flex flex-wrap items-center gap-2 mt-1 text-sm">
              {summary?.next_court_date && (
                <span>
                  <span className="text-muted-foreground">Next court date: </span>
                  <span className="font-medium">{summary.next_court_date}</span>
                  {summary.next_court_event ? ` · ${summary.next_court_event}` : ""}
                </span>
              )}
              {summary?.default_party_count > 0 && (
                <Badge variant="destructive" title="A party has default entered or default judgment requested">
                  Default{summary.default_party_count > 1 ? ` (${summary.default_party_count})` : ""}
                </Badge>
              )}
            </div>
          )}
        </div>
        {!resolved && (
          <div className="flex flex-wrap gap-2">
            <Button className="gap-1.5" onClick={() => setLogOpen(true)}><NotebookPen className="w-4 h-4" /> Log update</Button>
            <Button variant="outline" className="gap-1.5" onClick={() => setMoveOpen(true)}><MoveRight className="w-4 h-4" /> Move stage</Button>
            <Button variant="outline" className="gap-1.5" onClick={() => setResolveOpen(true)}><Gavel className="w-4 h-4" /> Resolve</Button>
          </div>
        )}
      </div>

      {/* Every case, resolved included. The card saves only through setStrategy (the RPC). */}
      <OurStrategyCard legalCase={c} />

      <StageTracker stage={c.stage} events={events} selected={stageFilter}
        onSelect={(s) => { setStageFilter(s); setTab("updates"); }} />

      <Card>
        <CardContent className="pt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
          <div className="sm:col-span-3">
            <span className="text-muted-foreground">Status: </span>{c.status_summary || "—"}
          </div>
          {c.stage === "discovery" && (
            <div><span className="text-muted-foreground">Discovery: </span><Badge variant="secondary">{discoveryTurnLabel(c.discovery_turn)}</Badge></div>
          )}
          <div>
            <span className="text-muted-foreground">Individuals named: </span>{c.individuals_named || "—"}
            {c.individuals_removed && <span className="ml-1 text-green-700">(removed{c.individuals_removed_on ? ` ${c.individuals_removed_on}` : ""})</span>}
          </div>
          <div>
            <span className="text-muted-foreground">Next review: </span>
            {resolved ? "— (resolved)" : next
              ? <span className={isReviewOverdue(next, today) ? "text-red-600 font-medium" : ""}>{next}{isReviewOverdue(next, today) ? " (overdue)" : ""}</span>
              : "—"}
          </div>
          <div><span className="text-muted-foreground">Stage: </span>{stageLabel(c.stage)}</div>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full sm:w-auto h-auto grid grid-cols-3 sm:inline-flex">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="updates">Updates</TabsTrigger>
          <TabsTrigger value="parties">Parties</TabsTrigger>
          <TabsTrigger value="court-dates">Court dates</TabsTrigger>
          <TabsTrigger value="money">Money</TabsTrigger>
          <TabsTrigger value="documents">Documents</TabsTrigger>
        </TabsList>
        <TabsContent value="overview"><OverviewTab legalCase={c} llcs={llcs} /></TabsContent>
        <TabsContent value="updates">
          {!resolved && (
            <div className="flex flex-wrap gap-2 mb-3">
              <Button size="sm" className="gap-1.5" onClick={() => setLogOpen(true)}><NotebookPen className="w-4 h-4" /> Log update</Button>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setResolveOpen(true)}><Gavel className="w-4 h-4" /> Resolve</Button>
            </div>
          )}
          <UpdatesTab updates={updates} stageFilter={stageFilter} authorLabel={authorLabel} />
        </TabsContent>
        <TabsContent value="parties"><PartiesTab legalCase={c} /></TabsContent>
        <TabsContent value="court-dates"><CourtDatesTab legalCase={c} /></TabsContent>
        <TabsContent value="money"><MoneyTab legalCase={c} llcs={llcs} /></TabsContent>
        <TabsContent value="documents"><DocumentsTab legalCase={c} authorLabel={docAuthorLabel} /></TabsContent>
      </Tabs>

      <LogUpdateDialog open={logOpen} onOpenChange={setLogOpen} legalCase={c} />
      <MoveStageDialog open={moveOpen} onOpenChange={setMoveOpen} legalCase={c} />
      <ResolveDialog open={resolveOpen} onOpenChange={setResolveOpen} legalCase={c} />
    </div>
  );
}

function useDocAuthorIds(caseId) {
  const { data: docs = [] } = useQuery({
    queryKey: ["lawsuit", caseId, "documents"],
    queryFn: () => listDocuments(caseId),
  });
  return useMemo(() => docs.map((d) => d.uploaded_by), [docs]);
}
