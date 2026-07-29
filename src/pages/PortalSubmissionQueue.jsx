import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO, differenceInCalendarDays, isWeekend } from "date-fns";
import {
  AlertTriangle, CheckCircle2, Clock, Filter, Upload,
  Building2, RefreshCw, Paperclip, X,
  ChevronUp, ChevronDown, ChevronsUpDown
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import PortalLinkButton from "@/components/payer/PortalLinkButton";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";

// Accepted proof-of-submission file types (matches the invoice paperclip flow's intent).
const ACCEPTED_PROOF_TYPES = "application/pdf,image/png,image/jpeg,image/webp";

// Business days elapsed (exclude weekends)
function businessDaysSince(dateStr) {
  if (!dateStr) return 0;
  const start = parseISO(dateStr);
  const today = new Date();
  let count = 0;
  const cur = new Date(start);
  while (cur < today) {
    cur.setDate(cur.getDate() + 1);
    if (!isWeekend(cur)) count++;
  }
  return count;
}

const ESCALATION_THRESHOLD = 1; // business days

// ---- Column sorting (client-side, over the full filtered dataset) ----
// Each sortable column declares the RAW value to compare (never the formatted
// display string) and its type, which selects a type-aware comparator.
//   string / label -> localeCompare { numeric:true, sensitivity:'base' }
//   number         -> numeric compare on the raw number
//   date           -> compare parsed timestamps
const SORT_COLUMNS = {
  status:    { type: "label",  get: (r) => (r.escalated ? "Overdue" : "Pending") },
  resident:  { type: "string", get: (r) => r.residentName },
  facility:  { type: "string", get: (r) => r.facilityName },
  payer:     { type: "string", get: (r) => r.payerName },
  number:    { type: "string", get: (r) => r.number },
  amount:    { type: "number", get: (r) => r.total },
  period:    { type: "date",   get: (r) => r.period_start },
  generated: { type: "date",   get: (r) => r.date },
  bizDays:   { type: "number", get: (r) => r.bizDays },
};

// Blank = null / undefined / empty string / the "—" fallback. Blanks (and
// non-finite numbers / unparseable dates) always sort LAST in both directions.
function isBlank(v) {
  return v === null || v === undefined || v === "" || v === "—";
}

// Returns a comparable sort key, flagging "empty" values that must sort last.
function sortKey(raw, type) {
  if (isBlank(raw)) return { empty: true };
  if (type === "number") {
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) ? { empty: false, value: n } : { empty: true };
  }
  if (type === "date") {
    const t = parseISO(raw).getTime();
    return Number.isNaN(t) ? { empty: true } : { empty: false, value: t };
  }
  // string / label
  return { empty: false, value: String(raw) };
}

function makeComparator(colKey, dir) {
  const col = SORT_COLUMNS[colKey];
  return (a, b) => {
    const ka = sortKey(col.get(a), col.type);
    const kb = sortKey(col.get(b), col.type);
    // Empties sort last regardless of direction (applied BEFORE the dir flip).
    if (ka.empty && kb.empty) return 0;
    if (ka.empty) return 1;
    if (kb.empty) return -1;
    let cmp;
    if (col.type === "string" || col.type === "label") {
      cmp = ka.value.localeCompare(kb.value, undefined, { numeric: true, sensitivity: "base" });
    } else {
      cmp = ka.value - kb.value;
    }
    return dir === "asc" ? cmp : -cmp;
  };
}

export default function PortalSubmissionQueue() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [payerFilter, setPayerFilter] = useState("all");
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [submitDialog, setSubmitDialog] = useState(null); // invoice object
  const [confirmRef, setConfirmRef] = useState("");
  const [confirmNotes, setConfirmNotes] = useState("");
  const [proofFiles, setProofFiles] = useState([]); // File[] selected in the dialog

  // Column sort: sortColumn === null => default order (the bizDays-desc order
  // already baked into `enriched`); otherwise apply the type-aware comparator.
  const [sortColumn, setSortColumn] = useState(null);
  const [sortDir, setSortDir] = useState("asc");

  // Data fetching — direct delivery_status='portal_required' filter (was previously
  // filtering on delivery_status='not_sent' then narrowing in-memory by alias).
  const { data: invoices = [], isLoading, refetch } = useQuery({
    queryKey: ["accounting-invoices", "queue", "portal_required"],
    queryFn: () => base44.entities.AccountingInvoice.filter({
      delivery_status: "portal_required",
    }),
    refetchInterval: 60000,
  });

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["all-billing-profiles"],
    queryFn: () => base44.entities.BillingProfile.list(),
  });

  // Build lookup maps
  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);
  const profileMap = useMemo(() => Object.fromEntries(billingProfiles.map(p => [p.id, p])), [billingProfiles]);

  // Already filtered by delivery_status='portal_required' in the query above;
  // keep the variable name for downstream consumers.
  const portalInvoices = invoices;

  // Enrich with computed fields
  const enriched = useMemo(() => {
    return portalInvoices.map(inv => {
      const resident = residentMap[inv.resident_id];
      const profile = profileMap[inv.billing_profile_id];
      const alias = aliasMap[inv.payer_alias_id] || (profile ? aliasMap[profile.payer_alias_id] : null);
      const facility = facilityMap[inv.facility_id] || (resident ? facilityMap[resident.assigned_facility_id] : null);
      const bizDays = businessDaysSince(inv.created_date || inv.date);
      const escalated = bizDays > ESCALATION_THRESHOLD;

      return {
        ...inv,
        residentName: resident ? `${resident.first_name} ${resident.last_name}` : "—",
        facilityName: facility?.name || "—",
        facilityId: facility?.id || null,
        payerName: alias?.alias || inv.payer_name || "—",
        payerAliasId: alias?.id || inv.payer_alias_id,
        bizDays,
        escalated,
      };
    }).sort((a, b) => b.bizDays - a.bizDays);
  }, [portalInvoices, residentMap, facilityMap, aliasMap, profileMap]);

  // Unique payers / facilities for filter dropdowns
  const uniquePayers = useMemo(() => {
    const seen = new Map();
    enriched.forEach(r => { if (r.payerName !== "—") seen.set(r.payerAliasId || r.payerName, r.payerName); });
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }, [enriched]);

  const uniqueFacilities = useMemo(() => {
    const seen = new Map();
    enriched.forEach(r => { if (r.facilityId) seen.set(r.facilityId, r.facilityName); });
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }, [enriched]);

  // Apply filters
  const filtered = useMemo(() => {
    return enriched.filter(r => {
      if (payerFilter !== "all" && (r.payerAliasId || r.payerName) !== payerFilter) return false;
      if (facilityFilter !== "all" && r.facilityId !== facilityFilter) return false;
      return true;
    });
  }, [enriched, payerFilter, facilityFilter]);

  const escalatedCount = filtered.filter(r => r.escalated).length;

  // Apply the active sort AFTER filtering, over the full filtered array.
  // Non-mutating: never call .sort() on `enriched` or `filtered` directly.
  // When sortColumn is null, no comparator runs and the default order stands.
  // JS sort is stable (ES2019), so ties keep the bizDays-desc default tiebreak.
  const sorted = useMemo(() => {
    if (!sortColumn || !SORT_COLUMNS[sortColumn]) return filtered;
    return [...filtered].sort(makeComparator(sortColumn, sortDir));
  }, [filtered, sortColumn, sortDir]);

  // Tri-state cycle: asc -> desc -> null (default order). Clicking a different
  // column selects it ascending, resetting the previous column.
  const handleSort = (colKey) => {
    if (sortColumn !== colKey) {
      setSortColumn(colKey);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortColumn(null);
    }
  };

  // Submit mutation
  const submitMutation = useMutation({
    mutationFn: async ({ invoice, ref, notes, files }) => {
      const user = await base44.auth.me();
      const now = new Date().toISOString();

      // Upload any proof-of-submission files FIRST, reusing the exact invoice-attachment
      // path/bucket the paperclip viewer reads from (billing-documents ->
      // invoice-attachments/{invoice_id}/{timestamp}.{ext}). APPEND to the invoice's
      // existing attachment_urls so prior attachments are preserved. If any upload
      // fails, throw before touching delivery_status — the invoice is NOT marked submitted.
      let attachmentUpdate = {};
      if (files && files.length > 0) {
        const existing = Array.isArray(invoice.attachment_urls) ? invoice.attachment_urls : [];
        const uploadedUrls = [];
        for (const file of files) {
          const ext = file.name.split(".").pop();
          // Index suffix guarantees uniqueness when several files share a millisecond.
          const path = `invoice-attachments/${invoice.id}/${Date.now()}-${uploadedUrls.length}.${ext}`;
          const { error } = await supabase.storage
            .from(BUCKETS.BILLING_DOCUMENTS)
            .upload(path, file, { upsert: false, contentType: file.type || undefined });
          if (error) throw new Error(`Upload failed for "${file.name}": ${error.message}`);
          const { data: urlData } = supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path);
          uploadedUrls.push(urlData.publicUrl);
        }
        attachmentUpdate = { attachment_urls: [...existing, ...uploadedUrls] };
      }

      const noteStr = [
        ref ? `Confirmation #: ${ref}` : null,
        notes ? notes : null,
        `Submitted by: ${user.full_name || user.email} on ${format(new Date(), "MMM d, yyyy h:mm a")}`,
      ].filter(Boolean).join(" | ");

      await base44.entities.AccountingInvoice.update(invoice.id, {
        ...attachmentUpdate,
        delivery_status: "portal_uploaded",
        delivered_at: now,
        delivered_by: user.email,
        delivery_method: "portal_upload",
        notes: [invoice.notes, noteStr].filter(Boolean).join("\n"),
        last_edited_by_email: user.email,
        last_edited_at: now,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      
      setSubmitDialog(null);
      setConfirmRef("");
      setConfirmNotes("");
      setProofFiles([]);
      toast({ title: "Marked as submitted" });
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const openSubmit = (inv) => {
    setSubmitDialog(inv);
    setConfirmRef("");
    setConfirmNotes("");
    setProofFiles([]);
  };

  const addProofFiles = (fileList) => {
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;
    setProofFiles(prev => {
      // De-dupe by name+size so re-picking the same file doesn't double it.
      const seen = new Set(prev.map(f => `${f.name}:${f.size}`));
      const merged = [...prev];
      for (const f of incoming) {
        const key = `${f.name}:${f.size}`;
        if (!seen.has(key)) { seen.add(key); merged.push(f); }
      }
      return merged;
    });
  };

  const removeProofFile = (idx) => {
    setProofFiles(prev => prev.filter((_, i) => i !== idx));
  };

  // Sortable header cell: a real <button> inside the <th>, keyboard focusable
  // (activates on Enter/Space natively), with aria-sort reflected on the <th>.
  // The button is inline-flex so the cell's text-align (right/center) still
  // positions it. Idle indicator uses ChevronsUpDown at reduced opacity.
  const SortableHead = ({ colKey, label, className = "" }) => {
    const active = sortColumn === colKey;
    const ariaSort = active ? (sortDir === "asc" ? "ascending" : "descending") : "none";
    const Icon = active ? (sortDir === "asc" ? ChevronUp : ChevronDown) : ChevronsUpDown;
    return (
      <TableHead className={className} aria-sort={ariaSort}>
        <button
          type="button"
          onClick={() => handleSort(colKey)}
          className="inline-flex items-center gap-1 select-none rounded hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        >
          <span>{label}</span>
          <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? "" : "opacity-40"}`} />
        </button>
      </TableHead>
    );
  };

  return (
    <div>
      <PageHeader
        title="Portal Submission Queue"
        description="Invoices requiring manual upload to payer portals (Kaiser, Alta, Sutter, ILS, CalAIM)"
      >
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          <RefreshCw className="w-3.5 h-3.5 mr-1.5" />Refresh
        </Button>
      </PageHeader>

      {/* Escalation banner */}
      {escalatedCount > 0 && (
        <div className="mb-4 flex items-center gap-3 px-4 py-3 bg-red-50 border border-red-300 rounded-lg text-red-800">
          <AlertTriangle className="w-5 h-5 shrink-0 text-red-600" />
          <div>
            <p className="font-semibold text-sm">
              {escalatedCount} invoice{escalatedCount !== 1 ? "s" : ""} overdue for portal submission
            </p>
            <p className="text-xs mt-0.5">
              These invoices have been waiting more than {ESCALATION_THRESHOLD} business days without being marked submitted.
              A SystemAlert has been generated for the billing supervisor.
            </p>
          </div>
        </div>
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-3 gap-4 mb-5">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground mb-1">Pending Submission</p>
            <p className="text-2xl font-bold text-foreground">{filtered.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground mb-1">Escalated (&gt;{ESCALATION_THRESHOLD} biz days)</p>
            <p className={`text-2xl font-bold ${escalatedCount > 0 ? "text-red-600" : "text-foreground"}`}>{escalatedCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground mb-1">Total Amount Pending</p>
            <p className="text-2xl font-bold text-foreground">
              ${filtered.reduce((s, r) => s + (r.total || 0), 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card className="mb-4">
        <CardContent className="p-3">
          <div className="flex flex-wrap items-center gap-3">
            <Filter className="w-4 h-4 text-muted-foreground shrink-0" />
            <div className="flex items-center gap-2">
              <Label className="text-xs whitespace-nowrap">Payer</Label>
              <Select value={payerFilter} onValueChange={setPayerFilter}>
                <SelectTrigger className="h-8 w-44 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Payers</SelectItem>
                  {uniquePayers.map(p => (
                    <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Label className="text-xs whitespace-nowrap">Facility</Label>
              <Select value={facilityFilter} onValueChange={setFacilityFilter}>
                <SelectTrigger className="h-8 w-48 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Facilities</SelectItem>
                  {uniqueFacilities.map(f => (
                    <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {(payerFilter !== "all" || facilityFilter !== "all") && (
              <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setPayerFilter("all"); setFacilityFilter("all"); }}>
                Clear filters
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Queue table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-16">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-16 text-center">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-3" />
              <p className="text-sm font-medium text-foreground">Queue is clear</p>
              <p className="text-xs text-muted-foreground mt-1">No portal invoices pending submission.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead colKey="status" label="Status" />
                  <SortableHead colKey="resident" label="Resident" />
                  <SortableHead colKey="facility" label="Facility" />
                  <SortableHead colKey="payer" label="Payer" />
                  <SortableHead colKey="number" label="Invoice #" />
                  <SortableHead colKey="amount" label="Amount" className="text-right" />
                  <SortableHead colKey="period" label="Period" />
                  <SortableHead colKey="generated" label="Generated" />
                  <SortableHead colKey="bizDays" label="Days Waiting" className="text-center" />
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map(inv => (
                  <TableRow
                    key={inv.id}
                    className={inv.escalated ? "bg-red-50 hover:bg-red-100" : ""}
                  >
                    <TableCell>
                      {inv.escalated ? (
                        <Badge variant="outline" className="text-xs bg-red-100 text-red-700 border-red-300 flex items-center gap-1 w-fit">
                          <AlertTriangle className="w-3 h-3" />Overdue
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs bg-amber-50 text-amber-700 border-amber-200 flex items-center gap-1 w-fit">
                          <Clock className="w-3 h-3" />Pending
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-sm font-medium">{inv.residentName}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      <div className="flex items-center gap-1">
                        <Building2 className="w-3 h-3" />
                        {inv.facilityName}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-xs">{inv.payerName}</Badge>
                    </TableCell>
                    <TableCell className="text-xs font-mono text-muted-foreground">{inv.number || "—"}</TableCell>
                    <TableCell className="text-right font-semibold text-sm">
                      ${(inv.total || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {inv.period_start && inv.period_end
                        ? `${inv.period_start} – ${inv.period_end}`
                        : "—"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {inv.date ? format(parseISO(inv.date), "MMM d, yyyy") : "—"}
                    </TableCell>
                    <TableCell className="text-center">
                      <span className={`text-sm font-bold ${inv.escalated ? "text-red-600" : inv.bizDays >= 2 ? "text-amber-600" : "text-foreground"}`}>
                        {inv.bizDays}d
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <PortalLinkButton alias={aliasMap[inv.payerAliasId]} variant="button" />
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                          onClick={() => openSubmit(inv)}
                        >
                          <Upload className="w-3 h-3 mr-1" />Mark Submitted
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Submit Dialog */}
      <Dialog open={!!submitDialog} onOpenChange={(open) => { if (!open) { setSubmitDialog(null); setProofFiles([]); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Mark as Submitted</DialogTitle>
          </DialogHeader>
          {submitDialog && (
            <div className="space-y-4">
              <div className="text-sm rounded-md bg-muted/40 border border-border p-3 space-y-1">
                <p><span className="text-muted-foreground">Resident:</span> <span className="font-medium">{submitDialog.residentName}</span></p>
                <p><span className="text-muted-foreground">Payer:</span> <span className="font-medium">{submitDialog.payerName}</span></p>
                <p><span className="text-muted-foreground">Invoice:</span> <span className="font-mono font-medium">{submitDialog.number || submitDialog.id}</span></p>
                <p><span className="text-muted-foreground">Amount:</span> <span className="font-semibold">${(submitDialog.total || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}</span></p>
              </div>
              <div>
                <Label>Confirmation / Reference # <span className="text-muted-foreground text-xs">(optional)</span></Label>
                <Input
                  className="mt-1"
                  placeholder="e.g. MC-2026-00412"
                  value={confirmRef}
                  onChange={e => setConfirmRef(e.target.value)}
                />
              </div>
              <div>
                <Label>Notes <span className="text-muted-foreground text-xs">(optional)</span></Label>
                <Textarea
                  className="mt-1 min-h-[72px]"
                  placeholder="Any additional notes about this submission..."
                  value={confirmNotes}
                  onChange={e => setConfirmNotes(e.target.value)}
                />
              </div>
              <div>
                <Label>Proof of Submission <span className="text-muted-foreground text-xs">(optional)</span></Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Upload the submitted document or a screenshot/PDF of the portal confirmation.
                </p>
                {proofFiles.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {proofFiles.map((file, i) => (
                      <div key={`${file.name}-${file.size}-${i}`} className="flex items-center gap-2 p-2 rounded-lg border text-xs">
                        <Paperclip className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                        <span className="flex-1 min-w-0 truncate" title={file.name}>{file.name}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 shrink-0 text-destructive hover:text-destructive"
                          onClick={() => removeProofFile(i)}
                          disabled={submitMutation.isPending}
                        >
                          <X className="w-3 h-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                <label className="mt-2 flex items-center gap-2 p-2 rounded-lg border border-dashed cursor-pointer hover:bg-muted/30 transition-colors">
                  <Upload className="w-4 h-4 text-muted-foreground" />
                  <span className="text-xs text-muted-foreground">Add file(s) — PDF, PNG, JPEG, or WebP</span>
                  <input
                    type="file"
                    className="hidden"
                    multiple
                    accept={ACCEPTED_PROOF_TYPES}
                    onChange={e => { addProofFiles(e.target.files); e.target.value = ""; }}
                    disabled={submitMutation.isPending}
                  />
                </label>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setSubmitDialog(null); setProofFiles([]); }} disabled={submitMutation.isPending}>Cancel</Button>
            <Button
              className="bg-emerald-600 text-white hover:bg-emerald-700"
              onClick={() => submitMutation.mutate({ invoice: submitDialog, ref: confirmRef, notes: confirmNotes, files: proofFiles })}
              disabled={submitMutation.isPending}
            >
              {submitMutation.isPending ? (
                <span className="flex items-center gap-2">
                  <span className="w-3.5 h-3.5 border-2 border-white/70 border-t-transparent rounded-full animate-spin" />
                  {proofFiles.length > 0 ? "Uploading…" : "Saving..."}
                </span>
              ) : "Confirm Submission"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}