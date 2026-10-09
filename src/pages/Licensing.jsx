import React, { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Plus, NotebookPen, ShieldCheck } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { todayLA } from "@/lib/dateLA";
import {
  KINDS, stagesFor, stageLabel, kindLabel, filterItems, isReviewOverdue, isDeadlinePassed, facilityLabel,
  DUE_PARAM, DUE_PARAM_VALUE,
} from "@/lib/licensingItems";
import { listItemSummaries, listLlcs, listFacilities, getItem } from "@/lib/licensingItemsData";
import LogUpdateDialog from "@/components/licensing/LogUpdateDialog";
import { AddItemDialog } from "@/components/licensing/ItemDialogs";

function NextReview({ date, today }) {
  if (!date) return <span className="text-muted-foreground">—</span>;
  const overdue = isReviewOverdue(date, today);
  return <span className={overdue ? "text-red-600 font-medium" : ""}>{date}{overdue ? " (overdue)" : ""}</span>;
}
function Deadline({ date, today }) {
  if (!date) return <span className="text-muted-foreground">—</span>;
  const passed = isDeadlinePassed(date, today);
  return <span className={passed ? "text-red-600 font-medium" : ""}>{date}</span>;
}

export default function Licensing() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = todayLA();
  const [kind, setKind] = useState("all");
  const [stage, setStage] = useState("all");
  const [includeResolved, setIncludeResolved] = useState(false);
  const dueOnly = params.get(DUE_PARAM) === DUE_PARAM_VALUE;
  const setDueOnly = (on) => {
    const next = new URLSearchParams(params);
    if (on) next.set(DUE_PARAM, DUE_PARAM_VALUE); else next.delete(DUE_PARAM);
    setParams(next, { replace: true });
  };
  const [addOpen, setAddOpen] = useState(false);
  const [logItem, setLogItem] = useState(null);

  const { data: rows = [], isLoading, error } = useQuery({ queryKey: ["licensing"], queryFn: listItemSummaries });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs", "licensing"], queryFn: listLlcs, staleTime: 10 * 60 * 1000 });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities", "licensing"], queryFn: listFacilities, staleTime: 10 * 60 * 1000 });
  const facilityById = useMemo(() => Object.fromEntries(facilities.map((f) => [f.id, f])), [facilities]);
  // Stage options follow the chosen kind (stage values are unique across kinds).
  const stageOptions = kind === "all" ? [...stagesFor("application"), ...stagesFor("enforcement")] : stagesFor(kind);

  const visible = useMemo(
    () => filterItems(rows, { kind, stage, dueOnly, includeResolved, today })
      .sort((a, b) => (a.next_deadline_date || a.next_review_date || "9999").localeCompare(b.next_deadline_date || b.next_review_date || "9999")
        || a.nickname.localeCompare(b.nickname)),
    [rows, kind, stage, dueOnly, includeResolved, today],
  );

  const openLog = async (row) => {
    const full = await getItem(row.id);
    if (full) setLogItem(full);
  };
  const homeOf = (r) => (r.facility_id ? facilityLabel(facilityById[r.facility_id]) : "—");

  return (
    <div>
      <PageHeader title="Licensing" description="CCLD enforcement, new RCFE applications and license changes. Run the Monday review from this page.">
        <Button onClick={() => setAddOpen(true)} className="gap-1.5"><Plus className="w-4 h-4" /> Add item</Button>
      </PageHeader>

      <div className="flex flex-col sm:flex-row sm:items-end gap-3 mb-4 flex-wrap">
        <div className="grid grid-cols-2 gap-3 sm:flex sm:gap-3">
          <Select value={kind} onValueChange={(v) => { setKind(v); setStage("all"); }}>
            <SelectTrigger className="sm:w-48" aria-label="Kind"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All kinds</SelectItem>
              {KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{kindLabel(k.value)}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={stage} onValueChange={setStage}>
            <SelectTrigger className="sm:w-52" aria-label="Stage"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All stages</SelectItem>
              {stageOptions.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="lic-due-only" checked={dueOnly} onCheckedChange={setDueOnly} />
          <Label htmlFor="lic-due-only" title="Review date or next deadline is today or earlier">Due (review or deadline)</Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="lic-resolved" checked={includeResolved} onCheckedChange={setIncludeResolved} />
          <Label htmlFor="lic-resolved">Show resolved</Label>
        </div>
      </div>

      {error && <p className="text-sm text-red-600 mb-3">{error.message}</p>}
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : visible.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          <ShieldCheck className="w-6 h-6 mx-auto mb-2 opacity-50" />
          {rows.length === 0 ? "No licensing items yet. Use Add item to enter one." : "Nothing matches these filters."}
        </CardContent></Card>
      ) : (
        <>
          {/* Phone: cards */}
          <div className="space-y-3 md:hidden">
            {visible.map((r) => (
              <Card key={r.id}>
                <CardContent className="pt-4 space-y-2">
                  <Link to={`/licensing/${r.id}`} className="block">
                    <p className="font-semibold">{r.nickname}</p>
                    <p className="text-sm text-muted-foreground">
                      {kindLabel(r.kind)}{r.enforcement_action_type ? ` · ${r.enforcement_action_type}` : ""} · {homeOf(r)}
                    </p>
                  </Link>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant="secondary">{stageLabel(r.stage)}</Badge>
                    {r.resolved_on && <Badge variant="outline">Resolved</Badge>}
                  </div>
                  <div className="text-sm space-y-0.5">
                    <p>Deadline: <Deadline date={r.next_deadline_date} today={today} /></p>
                    <p>Next review: <NextReview date={r.next_review_date} today={today} /></p>
                  </div>
                  {r.status_summary && <p className="text-sm">{r.status_summary}</p>}
                  {!r.resolved_on && (
                    <div className="flex justify-end">
                      <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openLog(r)}>
                        <NotebookPen className="w-4 h-4" /> Log update
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
          {/* Desktop: table */}
          <div className="hidden md:block">
            <Card><Table>
              <TableHeader><TableRow>
                <TableHead>Item</TableHead><TableHead>Home</TableHead><TableHead>Stage</TableHead>
                <TableHead>Status</TableHead><TableHead>Deadline</TableHead><TableHead>Next review</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {visible.map((r) => (
                  <TableRow key={r.id} className="cursor-pointer" onClick={() => navigate(`/licensing/${r.id}`)}>
                    <TableCell>
                      <p className="font-medium">{r.nickname}</p>
                      <p className="text-xs text-muted-foreground">
                        {kindLabel(r.kind)}{r.enforcement_action_type ? ` · ${r.enforcement_action_type}` : ""}{r.ccld_number ? ` · ${r.ccld_number}` : ""}
                      </p>
                    </TableCell>
                    <TableCell>{homeOf(r)}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{stageLabel(r.stage)}</Badge>
                      {r.stage_reached_on && <span className="block text-xs text-muted-foreground mt-0.5">since {r.stage_reached_on}</span>}
                    </TableCell>
                    <TableCell className="max-w-xs text-sm">{r.resolved_on ? `Resolved ${r.resolved_on}` : r.status_summary || "—"}</TableCell>
                    <TableCell className="whitespace-nowrap"><Deadline date={r.next_deadline_date} today={today} /></TableCell>
                    <TableCell className="whitespace-nowrap"><NextReview date={r.next_review_date} today={today} /></TableCell>
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      {!r.resolved_on && (
                        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openLog(r)}>
                          <NotebookPen className="w-4 h-4" /> Log update
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table></Card>
          </div>
        </>
      )}

      <AddItemDialog open={addOpen} onOpenChange={setAddOpen} llcs={llcs} facilities={facilities}
        onCreated={(row) => row?.id && navigate(`/licensing/${row.id}`)} />
      <LogUpdateDialog open={!!logItem} onOpenChange={(o) => !o && setLogItem(null)} item={logItem} />
    </div>
  );
}
