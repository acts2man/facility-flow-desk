import React, { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Plus, NotebookPen, ClipboardList } from "lucide-react";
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
  STAGES, KINDS, stageLabel, kindLabel, filterItems, isReviewOverdue, facilityLabel, DUE_PARAM, DUE_PARAM_VALUE,
} from "@/lib/permitItems";
import { listItemSummaries, listLlcs, listFacilities, getItem } from "@/lib/permitItemsData";
import LogUpdateDialog from "@/components/permits/LogUpdateDialog";
import { AddItemDialog } from "@/components/permits/ItemDialogs";

function NextReview({ date, today }) {
  if (!date) return <span className="text-muted-foreground">—</span>;
  const overdue = isReviewOverdue(date, today);
  return <span className={overdue ? "text-red-600 font-medium" : ""}>{date}{overdue ? " (overdue)" : ""}</span>;
}

export default function PermitsProjects() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = todayLA();
  const [stage, setStage] = useState("all");
  const [kind, setKind] = useState("all");
  const [includeResolved, setIncludeResolved] = useState(false);
  const dueOnly = params.get(DUE_PARAM) === DUE_PARAM_VALUE;
  const setDueOnly = (on) => {
    const next = new URLSearchParams(params);
    if (on) next.set(DUE_PARAM, DUE_PARAM_VALUE); else next.delete(DUE_PARAM);
    setParams(next, { replace: true });
  };
  const [addOpen, setAddOpen] = useState(false);
  const [logItem, setLogItem] = useState(null);

  const { data: rows = [], isLoading, error } = useQuery({ queryKey: ["permits"], queryFn: listItemSummaries });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs", "permits"], queryFn: listLlcs, staleTime: 10 * 60 * 1000 });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities", "permits"], queryFn: listFacilities, staleTime: 10 * 60 * 1000 });
  const facilityById = useMemo(() => Object.fromEntries(facilities.map((f) => [f.id, f])), [facilities]);

  const visible = useMemo(
    () => filterItems(rows, { stage, kind, dueOnly, includeResolved, today })
      .sort((a, b) => (a.next_review_date || "9999").localeCompare(b.next_review_date || "9999") || a.nickname.localeCompare(b.nickname)),
    [rows, stage, kind, dueOnly, includeResolved, today],
  );

  // Log update needs the cadence fields, which the summary view does not carry.
  const openLog = async (row) => {
    const full = await getItem(row.id);
    if (full) setLogItem(full);
  };
  const homeOf = (r) => (r.facility_id ? facilityLabel(facilityById[r.facility_id]) : "—");

  return (
    <div>
      <PageHeader title="Permits & Projects" description="Executive only. Run the Monday review from this page.">
        <Button onClick={() => setAddOpen(true)} className="gap-1.5"><Plus className="w-4 h-4" /> Add item</Button>
      </PageHeader>

      <div className="flex flex-col sm:flex-row sm:items-end gap-3 mb-4 flex-wrap">
        <div className="grid grid-cols-2 gap-3 sm:flex sm:gap-3">
          <Select value={stage} onValueChange={setStage}>
            <SelectTrigger className="sm:w-52" aria-label="Stage"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All stages</SelectItem>
              {STAGES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger className="sm:w-40" aria-label="Kind"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Permits and projects</SelectItem>
              {KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.label}s</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="permit-due-only" checked={dueOnly} onCheckedChange={setDueOnly} />
          <Label htmlFor="permit-due-only" title="Next review date is today or earlier">Due for Monday review</Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="permit-resolved" checked={includeResolved} onCheckedChange={setIncludeResolved} />
          <Label htmlFor="permit-resolved">Show resolved</Label>
        </div>
      </div>

      {error && <p className="text-sm text-red-600 mb-3">{error.message}</p>}
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : visible.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          <ClipboardList className="w-6 h-6 mx-auto mb-2 opacity-50" />
          {rows.length === 0 ? "No permits or projects yet. Use Add item to enter one." : "Nothing matches these filters."}
        </CardContent></Card>
      ) : (
        <>
          {/* Phone: cards */}
          <div className="space-y-3 md:hidden">
            {visible.map((r) => (
              <Card key={r.id}>
                <CardContent className="pt-4 space-y-2">
                  <Link to={`/permits-projects/${r.id}`} className="block">
                    <p className="font-semibold">{r.nickname}</p>
                    <p className="text-sm text-muted-foreground">
                      {kindLabel(r.kind)}{r.agency ? ` · ${r.agency}` : ""} · {homeOf(r)}
                    </p>
                  </Link>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant="secondary">{stageLabel(r.stage)}</Badge>
                    {r.resolved_on && <Badge variant="outline">Resolved</Badge>}
                    <span>Next review: <NextReview date={r.next_review_date} today={today} /></span>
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
                <TableHead>Status</TableHead><TableHead>Responsible</TableHead><TableHead>Next review</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {visible.map((r) => (
                  <TableRow key={r.id} className="cursor-pointer" onClick={() => navigate(`/permits-projects/${r.id}`)}>
                    <TableCell>
                      <p className="font-medium">{r.nickname}</p>
                      <p className="text-xs text-muted-foreground">
                        {kindLabel(r.kind)}{r.agency ? ` · ${r.agency}` : ""}{r.reference_number ? ` · ${r.reference_number}` : ""}
                      </p>
                    </TableCell>
                    <TableCell>{homeOf(r)}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{stageLabel(r.stage)}</Badge>
                      {r.stage_reached_on && <span className="block text-xs text-muted-foreground mt-0.5">since {r.stage_reached_on}</span>}
                    </TableCell>
                    <TableCell className="max-w-xs text-sm">{r.resolved_on ? `Resolved ${r.resolved_on}` : r.status_summary || "—"}</TableCell>
                    <TableCell className="text-sm">{r.responsible_person || "—"}</TableCell>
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
        onCreated={(row) => row?.id && navigate(`/permits-projects/${row.id}`)} />
      <LogUpdateDialog open={!!logItem} onOpenChange={(o) => !o && setLogItem(null)} item={logItem} />
    </div>
  );
}
