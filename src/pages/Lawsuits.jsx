import React, { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Plus, NotebookPen, Scale, Search } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { todayLA } from "@/lib/dateLA";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import { STAGES, stageLabel, filterCases, isReviewOverdue, formatMoney, DUE_PARAM, DUE_PARAM_VALUE } from "@/lib/legalCases";
import { listCaseSummaries, listLlcs, getCase } from "@/lib/legalCasesData";
import LogUpdateDialog from "@/components/lawsuits/LogUpdateDialog";
import { AddCaseDialog } from "@/components/lawsuits/CaseDialogs";

function CaseNumber({ value, className = "" }) {
  if (!value) return <span className="text-muted-foreground">—</span>;
  return <span className={`font-mono tabular-nums whitespace-nowrap select-all ${className}`}>{value}</span>;
}

function NextCourtDate({ row }) {
  if (!row.next_court_date) return <span className="text-muted-foreground">—</span>;
  return (
    <span>
      {row.next_court_date}
      {row.next_court_event && <span className="block text-xs text-muted-foreground">{row.next_court_event}</span>}
    </span>
  );
}

function DefaultBadge({ row }) {
  if (!(row.default_party_count > 0)) return null;
  return (
    <Badge variant="destructive" title="A party has default entered or default judgment requested">
      Default{row.default_party_count > 1 ? ` (${row.default_party_count})` : ""}
    </Badge>
  );
}

function NextReview({ date, today }) {
  if (!date) return <span className="text-muted-foreground">—</span>;
  const overdue = isReviewOverdue(date, today);
  return <span className={overdue ? "text-red-600 font-medium" : ""}>{date}{overdue ? " (overdue)" : ""}</span>;
}

export default function Lawsuits() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = todayLA();
  const [stage, setStage] = useState("all");
  const [llcId, setLlcId] = useState("all");
  const [search, setSearch] = useState("");
  const dueOnly = params.get(DUE_PARAM) === DUE_PARAM_VALUE;
  const setDueOnly = (on) => {
    const next = new URLSearchParams(params);
    if (on) next.set(DUE_PARAM, DUE_PARAM_VALUE); else next.delete(DUE_PARAM);
    setParams(next, { replace: true });
  };
  const [addOpen, setAddOpen] = useState(false);
  const [logCase, setLogCase] = useState(null);

  const { data: rows = [], isLoading, error } = useQuery({ queryKey: ["lawsuits"], queryFn: listCaseSummaries });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs", "lawsuits"], queryFn: listLlcs, staleTime: 10 * 60 * 1000 });
  const llcByCode = useMemo(() => Object.fromEntries(llcs.map((l) => [l.llc_id, l])), [llcs]);
  const llcName = (code) => (code ? llcShortName(code, llcByCode) : "—");

  const visible = useMemo(
    () => filterCases(rows, { stage, llcId, dueOnly, search, today })
      .sort((a, b) => (a.next_review_date || "9999").localeCompare(b.next_review_date || "9999") || a.nickname.localeCompare(b.nickname)),
    [rows, stage, llcId, dueOnly, search, today],
  );
  const usedLlcs = useMemo(() => {
    const codes = new Set(rows.map((r) => r.llc_id).filter(Boolean));
    return sortLlcsByLabel(llcs.filter((l) => codes.has(l.llc_id)), llcByCode);
  }, [rows, llcs, llcByCode]);

  // Log update needs the cadence fields, which the summary view does not carry.
  const openLog = async (row) => {
    const full = await getCase(row.id);
    if (full) setLogCase(full);
  };

  return (
    <div>
      <PageHeader title="Lawsuits" description="Executive only. Run the Monday review from this page.">
        <Button onClick={() => setAddOpen(true)} className="gap-1.5"><Plus className="w-4 h-4" /> Add case</Button>
      </PageHeader>

      <div className="flex flex-col sm:flex-row sm:items-end gap-3 mb-4">
        <div className="relative sm:w-64">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
          <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Search case # or name" aria-label="Search case number or name" className="pl-8" />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:flex sm:gap-3">
          <Select value={stage} onValueChange={setStage}>
            <SelectTrigger className="sm:w-44" aria-label="Stage"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All open stages</SelectItem>
              {STAGES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={llcId} onValueChange={setLlcId}>
            <SelectTrigger className="sm:w-56" aria-label="LLC"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All LLCs</SelectItem>
              {usedLlcs.map((l) => <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="due-only" checked={dueOnly} onCheckedChange={setDueOnly} />
          <Label htmlFor="due-only" title="Next review date is today or earlier, or a scheduled court date is within 14 days">Due for Monday review</Label>
        </div>
      </div>

      {error && <p className="text-sm text-red-600 mb-3">{error.message}</p>}
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : visible.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          <Scale className="w-6 h-6 mx-auto mb-2 opacity-50" />
          {rows.length === 0 ? "No cases yet. Use Add case to enter one." : "No cases match these filters."}
        </CardContent></Card>
      ) : (
        <>
          {/* Phone: cards */}
          <div className="space-y-3 md:hidden">
            {visible.map((r) => (
              <Card key={r.id}>
                <CardContent className="pt-4 space-y-2">
                  {r.case_number && <p className="text-base font-semibold"><CaseNumber value={r.case_number} /></p>}
                  <Link to={`/lawsuits/${r.id}`} className="block">
                    <p className="font-semibold">{r.legal_name}</p>
                    <p className="text-sm text-muted-foreground">{r.nickname} · {llcName(r.llc_id)}</p>
                  </Link>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant="secondary">{stageLabel(r.stage)}</Badge>
                    <DefaultBadge row={r} />
                    <span>Next review: <NextReview date={r.next_review_date} today={today} /></span>
                  </div>
                  {r.next_court_date && (
                    <p className="text-sm">Next court date: {r.next_court_date}{r.next_court_event ? ` · ${r.next_court_event}` : ""}</p>
                  )}
                  {r.status_summary && <p className="text-sm">{r.status_summary}</p>}
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">Paid {formatMoney(r.total_paid)}</span>
                    {r.stage !== "resolved" && (
                      <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openLog(r)}>
                        <NotebookPen className="w-4 h-4" /> Log update
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
          {/* Desktop: table */}
          <div className="hidden md:block">
            <Card><Table>
              <TableHeader><TableRow>
                <TableHead className="whitespace-nowrap">Case #</TableHead><TableHead>Case</TableHead><TableHead>LLC</TableHead><TableHead>Stage</TableHead>
                <TableHead>Status</TableHead><TableHead>Next review</TableHead><TableHead>Next court date</TableHead>
                <TableHead className="text-right">Total paid</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {visible.map((r) => (
                  <TableRow key={r.id} className="cursor-pointer" onClick={() => navigate(`/lawsuits/${r.id}`)}>
                    {/* Clicking the number selects it for copying instead of opening the case. */}
                    <TableCell className="whitespace-nowrap cursor-text" onClick={(e) => e.stopPropagation()}>
                      <CaseNumber value={r.case_number} className="text-sm font-medium" />
                    </TableCell>
                    <TableCell>
                      <p className="font-medium">{r.legal_name}</p>
                      <p className="text-xs text-muted-foreground">{r.nickname}</p>
                      <DefaultBadge row={r} />
                    </TableCell>
                    <TableCell>{llcName(r.llc_id)}</TableCell>
                    <TableCell><Badge variant="secondary">{stageLabel(r.stage)}</Badge></TableCell>
                    <TableCell className="max-w-xs text-sm">{r.status_summary || "—"}</TableCell>
                    <TableCell className="whitespace-nowrap"><NextReview date={r.next_review_date} today={today} /></TableCell>
                    <TableCell className="whitespace-nowrap"><NextCourtDate row={r} /></TableCell>
                    <TableCell className="text-right">{formatMoney(r.total_paid)}</TableCell>
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      {r.stage !== "resolved" && (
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

      <AddCaseDialog open={addOpen} onOpenChange={setAddOpen} llcs={llcs} onCreated={(row) => row?.id && navigate(`/lawsuits/${row.id}`)} />
      <LogUpdateDialog open={!!logCase} onOpenChange={(o) => !o && setLogCase(null)} legalCase={logCase} />
    </div>
  );
}
