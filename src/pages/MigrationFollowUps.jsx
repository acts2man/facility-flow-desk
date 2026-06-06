/**
 * MigrationFollowUps
 * Admin view for reviewing and resolving migration follow-up items:
 *  - vacancy_tracker_no_qb_record
 *  - fuzzy_duplicate_review
 */
import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { CheckCircle2, AlertTriangle, Search, Filter, ChevronDown, ChevronRight } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { format } from "date-fns";

const CATEGORY_LABELS = {
  vacancy_tracker_no_qb_record: { label: "Vacancy Tracker", color: "bg-amber-100 text-amber-800" },
  fuzzy_duplicate_review: { label: "Fuzzy Duplicate", color: "bg-purple-100 text-purple-800" },
  unmatched_facility: { label: "Unmatched Facility", color: "bg-red-100 text-red-800" },
  unmatched_llc: { label: "Unmatched LLC", color: "bg-red-100 text-red-800" },
  orphan_reference: { label: "Orphan Reference", color: "bg-slate-100 text-slate-700" },
  other: { label: "Other", color: "bg-slate-100 text-slate-700" },
};

const STATUS_COLORS = {
  open: "bg-red-100 text-red-700",
  resolved: "bg-emerald-100 text-emerald-700",
  dismissed: "bg-slate-100 text-slate-500",
};

function FollowUpRow({ item, onResolve }) {
  const [open, setOpen] = useState(false);
  const cat = CATEGORY_LABELS[item.category] || CATEGORY_LABELS.other;

  return (
    <div className="border border-border rounded-lg overflow-hidden">
      <button
        className="w-full flex items-center gap-3 px-4 py-3 hover:bg-muted/30 transition-colors text-left"
        onClick={() => setOpen(v => !v)}
      >
        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${cat.color}`}>{cat.label}</span>
        <span className="flex-1 text-sm font-medium text-foreground truncate">{item.subject_name || item.issue || "Unnamed"}</span>
        {item.facility_name && <span className="text-xs text-muted-foreground hidden sm:block">{item.facility_name}</span>}
        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUS_COLORS[item.status] || STATUS_COLORS.open}`}>{item.status}</span>
        <span className="text-xs text-muted-foreground font-mono hidden md:block">{item.import_batch_id}</span>
        {open ? <ChevronDown className="w-4 h-4 shrink-0" /> : <ChevronRight className="w-4 h-4 shrink-0" />}
      </button>

      {open && (
        <div className="border-t bg-muted/20 px-4 py-4 space-y-3">
          <div className="grid grid-cols-2 gap-4 text-sm">
            {item.issue && <div><p className="text-xs text-muted-foreground mb-1">Issue</p><p>{item.issue}</p></div>}
            {item.suggested_action && <div><p className="text-xs text-muted-foreground mb-1">Suggested Action</p><p>{item.suggested_action}</p></div>}
            {item.facility_name && <div><p className="text-xs text-muted-foreground mb-1">Facility</p><p>{item.facility_name}</p></div>}
            {item.home_number && <div><p className="text-xs text-muted-foreground mb-1">Home #</p><p>{item.home_number}</p></div>}
          </div>
          {item.raw_data && Object.keys(item.raw_data).length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">View raw data</summary>
              <pre className="mt-2 p-2 bg-muted rounded text-xs overflow-x-auto">{JSON.stringify(item.raw_data, null, 2)}</pre>
            </details>
          )}
          {item.status === "open" && (
            <div className="flex gap-2 pt-2">
              <Button size="sm" onClick={() => onResolve(item, "resolved")} className="gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" /> Mark Resolved
              </Button>
              <Button size="sm" variant="outline" onClick={() => onResolve(item, "dismissed")}>
                Dismiss
              </Button>
            </div>
          )}
          {item.resolution_notes && (
            <div>
              <p className="text-xs text-muted-foreground mb-1">Resolution Notes</p>
              <p className="text-sm">{item.resolution_notes}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function MigrationFollowUps() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState("open");
  const [filterCategory, setFilterCategory] = useState("all");
  const [filterBatch, setFilterBatch] = useState("all");
  const [resolveDialog, setResolveDialog] = useState(null);
  const [resolveNotes, setResolveNotes] = useState("");

  const { data: items = [], isLoading } = useQuery({
    queryKey: ["migration-follow-ups"],
    queryFn: () => base44.entities.MigrationFollowUp.list("-created_date", 500),
  });

  const resolveMutation = useMutation({
    mutationFn: ({ id, status, notes }) =>
      base44.entities.MigrationFollowUp.update(id, {
        status,
        resolution_notes: notes || undefined,
        resolved_at: new Date().toISOString(),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["migration-follow-ups"] });
      setResolveDialog(null);
      setResolveNotes("");
      toast({ title: "Follow-up updated" });
    },
  });

  const batches = [...new Set(items.map(i => i.import_batch_id).filter(Boolean))];

  const filtered = items.filter(item => {
    if (filterStatus !== "all" && item.status !== filterStatus) return false;
    if (filterCategory !== "all" && item.category !== filterCategory) return false;
    if (filterBatch !== "all" && item.import_batch_id !== filterBatch) return false;
    if (search) {
      const q = search.toLowerCase();
      return (item.subject_name || "").toLowerCase().includes(q)
        || (item.issue || "").toLowerCase().includes(q)
        || (item.facility_name || "").toLowerCase().includes(q);
    }
    return true;
  });

  const openCount = items.filter(i => i.status === "open").length;
  const resolvedCount = items.filter(i => i.status === "resolved").length;

  const handleResolveClick = (item, defaultStatus) => {
    setResolveDialog({ item, defaultStatus });
    setResolveNotes("");
  };

  return (
    <div className="max-w-5xl mx-auto py-6 space-y-6">
      <PageHeader
        title="Migration Follow-Ups"
        description="Review and resolve items flagged during the QuickBooks migration import"
      />

      {/* Summary */}
      <div className="grid grid-cols-3 gap-4">
        <div className="border rounded-lg p-4 text-center">
          <p className="text-2xl font-bold text-red-700">{openCount}</p>
          <p className="text-xs text-muted-foreground mt-1">Open</p>
        </div>
        <div className="border rounded-lg p-4 text-center">
          <p className="text-2xl font-bold text-emerald-700">{resolvedCount}</p>
          <p className="text-xs text-muted-foreground mt-1">Resolved</p>
        </div>
        <div className="border rounded-lg p-4 text-center">
          <p className="text-2xl font-bold text-foreground">{items.length}</p>
          <p className="text-xs text-muted-foreground mt-1">Total</p>
        </div>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="pt-4 pb-4">
          <div className="flex flex-wrap gap-3">
            <div className="flex-1 min-w-48">
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search…" className="pl-9" />
              </div>
            </div>
            <Select value={filterStatus} onValueChange={setFilterStatus}>
              <SelectTrigger className="w-36"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="open">Open</SelectItem>
                <SelectItem value="resolved">Resolved</SelectItem>
                <SelectItem value="dismissed">Dismissed</SelectItem>
              </SelectContent>
            </Select>
            <Select value={filterCategory} onValueChange={setFilterCategory}>
              <SelectTrigger className="w-44"><SelectValue placeholder="Category" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                  <SelectItem key={k} value={k}>{v.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {batches.length > 1 && (
              <Select value={filterBatch} onValueChange={setFilterBatch}>
                <SelectTrigger className="w-44"><SelectValue placeholder="Batch" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Batches</SelectItem>
                  {batches.map(b => <SelectItem key={b} value={b}>{b}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Items */}
      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground text-sm">Loading…</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground text-sm">
          <CheckCircle2 className="w-8 h-8 mx-auto mb-2 text-emerald-500" />
          No follow-up items match your filters.
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map(item => (
            <FollowUpRow key={item.id} item={item} onResolve={handleResolveClick} />
          ))}
        </div>
      )}

      {/* Resolve dialog */}
      <Dialog open={!!resolveDialog} onOpenChange={() => setResolveDialog(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{resolveDialog?.defaultStatus === "resolved" ? "Mark as Resolved" : "Dismiss"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Resolution Notes (optional)</Label>
              <Textarea
                value={resolveNotes}
                onChange={e => setResolveNotes(e.target.value)}
                placeholder="What was done to resolve this issue?"
                className="min-h-[80px] mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveDialog(null)}>Cancel</Button>
            <Button
              onClick={() => resolveMutation.mutate({
                id: resolveDialog.item.id,
                status: resolveDialog.defaultStatus,
                notes: resolveNotes,
              })}
              disabled={resolveMutation.isPending}
            >
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}