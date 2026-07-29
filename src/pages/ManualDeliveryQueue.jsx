import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO, differenceInDays } from "date-fns";
import {
  AlertTriangle, CheckCircle2, Clock, Filter, FileDown,
  Building2, RefreshCw, UserCheck, ArrowUp, ArrowDown
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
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

const WARN_DAYS = 3;
const CRITICAL_DAYS = 7;

function ageDays(dateStr) {
  if (!dateStr) return 0;
  return Math.max(0, differenceInDays(new Date(), parseISO(dateStr)));
}

export default function ManualDeliveryQueue() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [facilityFilter, setFacilityFilter] = useState("all");
  const [llcFilter, setLlcFilter] = useState("all");
  const [deliverDialog, setDeliverDialog] = useState(null);
  const [homeAdminEmail, setHomeAdminEmail] = useState("");
  const [deliveryNotes, setDeliveryNotes] = useState("");
  const [downloadingId, setDownloadingId] = useState(null);
  const [sortKey, setSortKey] = useState(null);
  const [sortDir, setSortDir] = useState("asc");

  const handleSort = (key) => {
    if (sortKey === key) {
      setSortDir(prev => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const { data: invoices = [], isLoading, refetch } = useQuery({
    queryKey: ["accounting-invoices", "queue", "manual_delivery_required"],
    queryFn: () => base44.entities.AccountingInvoice.filter({
      delivery_status: "manual_delivery_required",
    }),
    refetchInterval: 60000,
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list(),
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: () => base44.entities.FunctionalAssignment.list(),
  });

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
  });

  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["all-billing-profiles"],
    queryFn: () => base44.entities.BillingProfile.list(),
  });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const llcMap = useMemo(() => Object.fromEntries(llcs.map(l => [l.id, l])), [llcs]);
  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);
  const profileMap = useMemo(() => Object.fromEntries(billingProfiles.map(p => [p.id, p])), [billingProfiles]);

  // Home admin candidates for the resident's facility (used in Mark Delivered dialog).
  const homeAdminsForFacility = (facilityId) => {
    if (!facilityId) return [];
    return assignments.filter(a =>
      a.care_home_id === facilityId &&
      (a.assigned_role === "home_admin" || a.assigned_role === "care_home_admin")
    );
  };

  const enriched = useMemo(() => invoices.map(inv => {
    const resident = residentMap[inv.resident_id];
    const facility = facilityMap[inv.facility_id] || (resident ? facilityMap[resident.assigned_facility_id] : null);
    const profile = profileMap[inv.billing_profile_id];
    const alias = aliasMap[inv.payer_alias_id] || (profile ? aliasMap[profile.payer_alias_id] : null);
    const days = ageDays(inv.created_date || inv.date);
    return {
      ...inv,
      residentName: resident ? `${resident.first_name} ${resident.last_name}` : "—",
      facilityName: facility?.name || "—",
      facilityId: facility?.id || null,
      llcId: inv.llc_id || facility?.llc_id || null,
      payerAlias: alias || null,
      ageDays: days,
      ageBucket: days >= CRITICAL_DAYS ? "critical" : days >= WARN_DAYS ? "warn" : "ok",
    };
  }).sort((a, b) => b.ageDays - a.ageDays), [invoices, residentMap, facilityMap, aliasMap, profileMap]);

  const uniqueFacilities = useMemo(() => {
    const seen = new Map();
    enriched.forEach(r => { if (r.facilityId) seen.set(r.facilityId, r.facilityName); });
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }, [enriched]);

  const uniqueLlcs = useMemo(() => {
    const seen = new Map();
    enriched.forEach(r => { if (r.llcId) seen.set(r.llcId, llcMap[r.llcId]?.name || r.llcId); });
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }, [enriched, llcMap]);

  const filtered = useMemo(() => enriched.filter(r => {
    if (facilityFilter !== "all" && r.facilityId !== facilityFilter) return false;
    if (llcFilter !== "all" && r.llcId !== llcFilter) return false;
    return true;
  }), [enriched, facilityFilter, llcFilter]);

  const criticalCount = filtered.filter(r => r.ageBucket === "critical").length;

  const sortedRows = useMemo(() => {
    if (!sortKey) return filtered;
    const dir = sortDir === "asc" ? 1 : -1;
    const toAmount = (v) => {
      if (typeof v === "number") return v;
      const n = parseFloat(String(v ?? "").replace(/[$,]/g, ""));
      return Number.isNaN(n) ? 0 : n;
    };
    const toTime = (v) => {
      if (!v) return 0;
      const t = new Date(v).getTime();
      return Number.isNaN(t) ? 0 : t;
    };
    const cmp = (a, b) => {
      switch (sortKey) {
        case "amount":
          return (toAmount(a.total) - toAmount(b.total)) * dir;
        case "due_date":
          return (toTime(a.due_date) - toTime(b.due_date)) * dir;
        case "ageDays":
          return ((a.ageDays || 0) - (b.ageDays || 0)) * dir;
        case "status":
          return String(a.ageBucket || "").localeCompare(String(b.ageBucket || ""), undefined, { sensitivity: "base" }) * dir;
        case "resident":
          return String(a.residentName || "").localeCompare(String(b.residentName || ""), undefined, { sensitivity: "base" }) * dir;
        case "home":
          return String(a.facilityName || "").localeCompare(String(b.facilityName || ""), undefined, { sensitivity: "base" }) * dir;
        case "number":
          return String(a.number || "").localeCompare(String(b.number || ""), undefined, { sensitivity: "base", numeric: true }) * dir;
        default:
          return 0;
      }
    };
    return [...filtered].sort(cmp);
  }, [filtered, sortKey, sortDir]);

  // Generate PDF and trigger browser download
  const handleGeneratePdf = async (inv) => {
    setDownloadingId(inv.id);
    try {
      const res = await base44.functions.invoke("generateInvoiceDocument", {
        invoice_id: inv.id,
      });
      const data = res.data || res;
      const b64 = data?.pdf_base64;
      if (!b64) {
        toast({ title: "Error", description: data?.error || "PDF not returned", variant: "destructive" });
        return;
      }
      // Decode base64 → blob → download
      const byteChars = atob(b64);
      const byteNums = new Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) byteNums[i] = byteChars.charCodeAt(i);
      const blob = new Blob([new Uint8Array(byteNums)], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Invoice-${inv.number || inv.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast({ title: "PDF generated" });
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setDownloadingId(null);
    }
  };

  const deliverMutation = useMutation({
    mutationFn: async ({ invoice, home_admin_email, notes }) => {
      const res = await base44.functions.invoke("markInvoiceManualDelivered", {
        invoice_id: invoice.id,
        home_admin_email,
        notes,
      });
      const data = res.data || res;
      if (data?.error) throw new Error(data.error);
      return data;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      
      setDeliverDialog(null);
      setHomeAdminEmail("");
      setDeliveryNotes("");
      const taskCount = data?.reminder_tasks?.length ?? 0;
      toast({ title: "Marked delivered", description: `${taskCount} reminder task${taskCount !== 1 ? "s" : ""} scheduled.` });
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const openDeliver = (inv) => {
    setDeliverDialog(inv);
    setHomeAdminEmail("");
    setDeliveryNotes("");
  };

  const SortableHead = ({ sortKey: key, label, className = "", justify = "start" }) => {
    const active = sortKey === key;
    const justifyClass = justify === "end" ? "justify-end" : justify === "center" ? "justify-center" : "justify-start";
    return (
      <TableHead
        className={`cursor-pointer select-none hover:bg-muted/50 transition-colors ${className}`}
        onClick={() => handleSort(key)}
      >
        <span className={`inline-flex items-center gap-1 w-full ${justifyClass}`}>
          {label}
          {active && (sortDir === "asc"
            ? <ArrowUp className="w-3 h-3" />
            : <ArrowDown className="w-3 h-3" />)}
        </span>
      </TableHead>
    );
  };

  return (
    <div>
      <PageHeader
        title="Manual Delivery Queue"
        description="Invoices for residents without email — must be hand-delivered via Home Administrator"
      >
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          <RefreshCw className="w-3.5 h-3.5 mr-1.5" />Refresh
        </Button>
      </PageHeader>

      {criticalCount > 0 && (
        <div className="mb-4 flex items-center gap-3 px-4 py-3 bg-red-50 border border-red-300 rounded-lg text-red-800">
          <AlertTriangle className="w-5 h-5 shrink-0 text-red-600" />
          <div>
            <p className="font-semibold text-sm">
              {criticalCount} invoice{criticalCount !== 1 ? "s" : ""} 7+ days awaiting hand delivery
            </p>
            <p className="text-xs mt-0.5">
              Generate PDFs and post in the Teams channel for each home administrator.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-3 gap-4 mb-5">
        <Card><CardContent className="p-4">
          <p className="text-xs text-muted-foreground mb-1">Pending Hand Delivery</p>
          <p className="text-2xl font-bold text-foreground">{filtered.length}</p>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <p className="text-xs text-muted-foreground mb-1">7+ Days Overdue</p>
          <p className={`text-2xl font-bold ${criticalCount > 0 ? "text-red-600" : "text-foreground"}`}>{criticalCount}</p>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <p className="text-xs text-muted-foreground mb-1">Total Amount Pending</p>
          <p className="text-2xl font-bold text-foreground">
            ${filtered.reduce((s, r) => s + (r.total || 0), 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </p>
        </CardContent></Card>
      </div>

      <Card className="mb-4"><CardContent className="p-3">
        <div className="flex flex-wrap items-center gap-3">
          <Filter className="w-4 h-4 text-muted-foreground shrink-0" />
          <div className="flex items-center gap-2">
            <Label className="text-xs whitespace-nowrap">Home</Label>
            <Select value={facilityFilter} onValueChange={setFacilityFilter}>
              <SelectTrigger className="h-8 w-48 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Homes</SelectItem>
                {uniqueFacilities.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Label className="text-xs whitespace-nowrap">LLC</Label>
            <Select value={llcFilter} onValueChange={setLlcFilter}>
              <SelectTrigger className="h-8 w-48 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All LLCs</SelectItem>
                {uniqueLlcs.map(l => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {(facilityFilter !== "all" || llcFilter !== "all") && (
            <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setFacilityFilter("all"); setLlcFilter("all"); }}>
              Clear filters
            </Button>
          )}
        </div>
      </CardContent></Card>

      <Card><CardContent className="p-0">
        {isLoading ? (
          <div className="flex justify-center py-16">
            <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-16 text-center">
            <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-3" />
            <p className="text-sm font-medium text-foreground">Queue is clear</p>
            <p className="text-xs text-muted-foreground mt-1">No invoices awaiting hand delivery.</p>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <SortableHead sortKey="status" label="Status" />
                <SortableHead sortKey="resident" label="Resident" />
                <SortableHead sortKey="home" label="Home" />
                <SortableHead sortKey="number" label="Invoice #" />
                <SortableHead sortKey="amount" label="Amount" className="text-right" justify="end" />
                <SortableHead sortKey="due_date" label="Due Date" />
                <SortableHead sortKey="ageDays" label="Days Since Created" className="text-center" justify="center" />
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedRows.map(inv => (
                <TableRow
                  key={inv.id}
                  className={inv.ageBucket === "critical" ? "bg-red-50 hover:bg-red-100" : inv.ageBucket === "warn" ? "bg-amber-50 hover:bg-amber-100" : ""}
                >
                  <TableCell>
                    {inv.ageBucket === "critical" ? (
                      <Badge variant="outline" className="text-xs bg-red-100 text-red-700 border-red-300 flex items-center gap-1 w-fit">
                        <AlertTriangle className="w-3 h-3" />7+ days
                      </Badge>
                    ) : inv.ageBucket === "warn" ? (
                      <Badge variant="outline" className="text-xs bg-amber-100 text-amber-700 border-amber-300 flex items-center gap-1 w-fit">
                        <AlertTriangle className="w-3 h-3" />Aging
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-xs bg-blue-50 text-blue-700 border-blue-200 flex items-center gap-1 w-fit">
                        <Clock className="w-3 h-3" />Pending
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm font-medium">{inv.residentName}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    <div className="flex items-center gap-1">
                      <Building2 className="w-3 h-3" />{inv.facilityName}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs font-mono text-muted-foreground">{inv.number || "—"}</TableCell>
                  <TableCell className="text-right font-semibold text-sm">
                    ${(inv.total || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {inv.due_date ? format(parseISO(inv.due_date), "MMM d, yyyy") : "—"}
                  </TableCell>
                  <TableCell className="text-center">
                    <span className={`text-sm font-bold ${inv.ageBucket === "critical" ? "text-red-600" : inv.ageBucket === "warn" ? "text-amber-600" : "text-foreground"}`}>
                      {inv.ageDays}d
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <PortalLinkButton alias={inv.payerAlias} variant="button" />
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => handleGeneratePdf(inv)}
                        disabled={downloadingId === inv.id}
                      >
                        <FileDown className="w-3 h-3 mr-1" />
                        {downloadingId === inv.id ? "..." : "Generate PDF"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                        onClick={() => openDeliver(inv)}
                      >
                        <UserCheck className="w-3 h-3 mr-1" />Mark Delivered to Home Admin
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>

      {/* Mark Delivered Dialog */}
      <Dialog open={!!deliverDialog} onOpenChange={(open) => { if (!open) setDeliverDialog(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Mark Delivered to Home Admin</DialogTitle>
          </DialogHeader>
          {deliverDialog && (
            <div className="space-y-4">
              <div className="text-sm rounded-md bg-muted/40 border border-border p-3 space-y-1">
                <p><span className="text-muted-foreground">Resident:</span> <span className="font-medium">{deliverDialog.residentName}</span></p>
                <p><span className="text-muted-foreground">Home:</span> <span className="font-medium">{deliverDialog.facilityName}</span></p>
                <p><span className="text-muted-foreground">Invoice:</span> <span className="font-mono font-medium">{deliverDialog.number || deliverDialog.id}</span></p>
                <p><span className="text-muted-foreground">Amount:</span> <span className="font-semibold">${(deliverDialog.total || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}</span></p>
                <p><span className="text-muted-foreground">Due:</span> <span className="font-medium">{deliverDialog.due_date || "—"}</span></p>
              </div>
              <div>
                <Label>Home Administrator <span className="text-red-500">*</span></Label>
                {homeAdminsForFacility(deliverDialog.facilityId).length > 0 ? (
                  <Select value={homeAdminEmail} onValueChange={setHomeAdminEmail}>
                    <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="Select home admin..." /></SelectTrigger>
                    <SelectContent>
                      {homeAdminsForFacility(deliverDialog.facilityId).map(a => (
                        <SelectItem key={a.id} value={a.user_email}>{a.user_email}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <div className="mt-1 space-y-1.5">
                    <Input
                      className="h-8 text-xs"
                      placeholder="Enter admin email manually..."
                      value={homeAdminEmail}
                      onChange={e => setHomeAdminEmail(e.target.value)}
                    />
                    <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                      No home admins are assigned to this facility. To add them, go to{" "}
                      <a href="/AdminUsers" className="underline font-medium">User Management → Admin Users</a>{" "}
                      and assign the <strong>home_admin</strong> role with this facility.
                    </p>
                  </div>
                )}
              </div>
              <div>
                <Label>Notes <span className="text-muted-foreground text-xs">(optional)</span></Label>
                <Textarea
                  className="mt-1 min-h-[72px]"
                  placeholder="e.g., Posted in Teams channel at 2pm"
                  value={deliveryNotes}
                  onChange={e => setDeliveryNotes(e.target.value)}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Marking delivered will schedule 3 reminder calls (5 days before due, 1 day before, due date) for accounting follow-up.
              </p>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeliverDialog(null)}>Cancel</Button>
            <Button
              className="bg-emerald-600 text-white hover:bg-emerald-700"
              onClick={() => deliverMutation.mutate({
                invoice: deliverDialog,
                home_admin_email: homeAdminEmail,
                notes: deliveryNotes,
              })}
              disabled={deliverMutation.isPending || !homeAdminEmail}
            >
              {deliverMutation.isPending ? "Saving..." : "Confirm Delivery"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}