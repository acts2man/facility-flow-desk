import React, { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, NotebookPen, MoveRight, CheckCircle2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { todayLA } from "@/lib/dateLA";
import { llcShortName } from "@/lib/llcLabel";
import { stageLabel, kindLabel, outcomeLabel, isReviewOverdue, facilityLabel } from "@/lib/permitItems";
import {
  getItem, getItemSummary, listStageEvents, listUpdates, listLlcs, listFacilities, listDocuments,
} from "@/lib/permitItemsData";
import StageTracker from "@/components/permits/StageTracker";
import LogUpdateDialog from "@/components/permits/LogUpdateDialog";
import {
  MoveStageDialog, ResolveDialog, ResolveNowPrompt, RemoveItemDialog,
} from "@/components/permits/ItemDialogs";
import { OverviewTab, UpdatesTab, StageHistoryTab, DocumentsTab } from "@/components/permits/ItemTabs";
import { usePermitAuthorLabel } from "@/components/permits/usePermitAuthors";

export default function PermitDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const today = todayLA();
  const [tab, setTab] = useState(params.get("tab") || "updates");
  const [stageFilter, setStageFilter] = useState("all");
  const [logOpen, setLogOpen] = useState(params.get("log") === "1");
  const [moveOpen, setMoveOpen] = useState(false);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolvePrompt, setResolvePrompt] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);

  const { data: item, isLoading, error } = useQuery({ queryKey: ["permit", id], queryFn: () => getItem(id) });
  const { data: summary } = useQuery({ queryKey: ["permit", id, "summary"], queryFn: () => getItemSummary(id) });
  const { data: events = [] } = useQuery({ queryKey: ["permit", id, "events"], queryFn: () => listStageEvents(id) });
  const { data: updates = [] } = useQuery({ queryKey: ["permit", id, "updates"], queryFn: () => listUpdates(id) });
  const { data: docs = [] } = useQuery({ queryKey: ["permit", id, "documents"], queryFn: () => listDocuments(id) });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs", "permits"], queryFn: listLlcs, staleTime: 10 * 60 * 1000 });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities", "permits"], queryFn: listFacilities, staleTime: 10 * 60 * 1000 });
  const llcByCode = useMemo(() => Object.fromEntries(llcs.map((l) => [l.llc_id, l])), [llcs]);
  // Every person shown on this page goes through ONE label function: a
  // system-role account renders as "CRM Admin".
  const personIds = useMemo(
    () => [...updates.map((u) => u.author_id), ...events.map((e) => e.recorded_by), ...docs.map((d) => d.uploaded_by)],
    [updates, events, docs],
  );
  const authorLabel = usePermitAuthorLabel(personIds);

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error) return <p className="text-sm text-red-600">{error.message}</p>;
  if (!item) return <p className="text-sm text-muted-foreground">Item not found.</p>;

  const removed = Boolean(item.deleted_at);
  const resolved = Boolean(item.resolved_on);
  const open = !removed && !resolved;
  const next = summary?.next_review_date;
  const facility = facilities.find((f) => f.id === item.facility_id);
  return (
    <div className="space-y-5">
      <Link to="/permits-projects" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="w-4 h-4" /> Permits & Projects
      </Link>

      {removed && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          This item was removed{item.removal_reason ? ` (${item.removal_reason})` : ""}. It is kept for the record only.
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight break-words">{item.nickname}</h1>
            <Badge variant="outline">{kindLabel(item.kind)}</Badge>
            {resolved && <Badge variant="secondary">Resolved · {outcomeLabel(item.resolution_outcome)}</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {[item.agency, item.reference_number, facility ? facilityLabel(facility) : null,
              item.llc_id ? llcShortName(item.llc_id, llcByCode) : null, item.address].filter(Boolean).join(" · ") || "—"}
          </p>
          {item.description && <p className="text-sm mt-1">{item.description}</p>}
        </div>
        {open && (
          <div className="flex flex-wrap gap-2">
            <Button className="gap-1.5" onClick={() => setLogOpen(true)}><NotebookPen className="w-4 h-4" /> Log update</Button>
            <Button variant="outline" className="gap-1.5" onClick={() => setMoveOpen(true)}><MoveRight className="w-4 h-4" /> Move stage</Button>
            <Button variant="outline" className="gap-1.5" onClick={() => setResolveOpen(true)}><CheckCircle2 className="w-4 h-4" /> Resolve</Button>
            <Button variant="ghost" className="gap-1.5 text-red-700" onClick={() => setRemoveOpen(true)}><Trash2 className="w-4 h-4" /> Remove</Button>
          </div>
        )}
        {resolved && !removed && (
          <Button variant="ghost" className="gap-1.5 text-red-700 self-start" onClick={() => setRemoveOpen(true)}><Trash2 className="w-4 h-4" /> Remove</Button>
        )}
      </div>

      <StageTracker stage={item.stage} events={events} selected={stageFilter}
        onSelect={(s) => { setStageFilter(s); setTab("updates"); }} />

      <Card>
        <CardContent className="pt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
          <div className="sm:col-span-3"><span className="text-muted-foreground">Status: </span>{item.status_summary || "—"}</div>
          <div><span className="text-muted-foreground">Stage: </span>{stageLabel(item.stage)}{summary?.stage_reached_on ? ` since ${summary.stage_reached_on}` : ""}</div>
          <div><span className="text-muted-foreground">Responsible: </span>{item.responsible_person || "—"}</div>
          <div><span className="text-muted-foreground">Target date: </span>{item.target_date || "—"}</div>
          <div>
            <span className="text-muted-foreground">Next review: </span>
            {!open ? "—" : next
              ? <span className={isReviewOverdue(next, today) ? "text-red-600 font-medium" : ""}>{next}{isReviewOverdue(next, today) ? " (overdue)" : ""}</span>
              : "—"}
          </div>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full sm:w-auto grid grid-cols-4 sm:inline-flex">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="updates">Updates</TabsTrigger>
          <TabsTrigger value="stages">Stages</TabsTrigger>
          <TabsTrigger value="documents">Documents</TabsTrigger>
        </TabsList>
        <TabsContent value="overview"><OverviewTab item={item} llcs={llcs} facilities={facilities} readOnly={removed} /></TabsContent>
        <TabsContent value="updates">
          {open && (
            <div className="flex flex-wrap gap-2 mb-3">
              <Button size="sm" className="gap-1.5" onClick={() => setLogOpen(true)}><NotebookPen className="w-4 h-4" /> Log update</Button>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setResolveOpen(true)}><CheckCircle2 className="w-4 h-4" /> Resolve</Button>
            </div>
          )}
          <UpdatesTab updates={updates} stageFilter={stageFilter} authorLabel={authorLabel} />
        </TabsContent>
        <TabsContent value="stages"><StageHistoryTab events={events} authorLabel={authorLabel} /></TabsContent>
        <TabsContent value="documents"><DocumentsTab item={item} authorLabel={authorLabel} readOnly={removed} /></TabsContent>
      </Tabs>

      <LogUpdateDialog open={logOpen && open} onOpenChange={setLogOpen} item={item} />
      <MoveStageDialog open={moveOpen} onOpenChange={setMoveOpen} item={item} onReachedFinal={() => setResolvePrompt(true)} />
      <ResolveNowPrompt open={resolvePrompt} onOpenChange={setResolvePrompt}
        onResolve={() => { setResolvePrompt(false); setResolveOpen(true); }} />
      <ResolveDialog open={resolveOpen} onOpenChange={setResolveOpen} item={item} />
      <RemoveItemDialog open={removeOpen} onOpenChange={setRemoveOpen} item={item} onRemoved={() => navigate("/permits-projects")} />
    </div>
  );
}
