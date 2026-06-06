import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO, startOfMonth, endOfMonth, subMonths, addMonths, differenceInDays } from "date-fns";
import { ChevronLeft, ChevronRight, Play, Eye, AlertTriangle, Clock, CheckCircle2, XCircle, Zap } from "lucide-react";
import RecurringBillingPanel from "@/components/billing/RecurringBillingPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";

const PROFILE_TYPE_COLORS = {
  recuperative: "bg-orange-50 text-orange-700 border-orange-200",
  long_term:    "bg-blue-50 text-blue-700 border-blue-200",
  private_pay:  "bg-purple-50 text-purple-700 border-purple-200",
};

const RUN_STATUS_COLORS = {
  pending:   "bg-amber-50 text-amber-700",
  running:   "bg-blue-50 text-blue-700",
  completed: "bg-emerald-50 text-emerald-700",
  failed:    "bg-red-50 text-red-700",
};

function runInvoiceEngine(profiles, residents, billingPeriodStart, billingPeriodEnd, dryRun) {
  const results = [];
  const errors = [];
  const periodStart = parseISO(billingPeriodStart);
  const periodEnd = parseISO(billingPeriodEnd);
  const daysInPeriod = differenceInDays(periodEnd, periodStart) + 1;

  const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));

  for (const profile of profiles) {
    if (!profile.accounting_customer_id || !profile.resident_id) {
      errors.push(`Profile ${profile.id}: missing customer or resident`);
      continue;
    }
    if (!profile.rate_amount) {
      errors.push(`Profile ${profile.id}: missing rate amount`);
      continue;
    }

    // Auth gate for long_term
    if (profile.profile_type === "long_term") {
      if (!profile.authorization_start_date) {
        results.push({ ...profile, skipped: true, reason: "Awaiting authorization", resident: residentMap[profile.resident_id] });
        continue;
      }
      const authStart = parseISO(profile.authorization_start_date);
      if (authStart > periodEnd) {
        results.push({ ...profile, skipped: true, reason: "Auth date after period", resident: residentMap[profile.resident_id] });
        continue;
      }
    }

    // Recoup cap check
    if (profile.profile_type === "recuperative" && profile.max_days_allowed) {
      if ((profile.days_consumed || 0) >= profile.max_days_allowed && !profile.recoup_override) {
        results.push({ ...profile, skipped: true, reason: "Cap reached", resident: residentMap[profile.resident_id] });
        continue;
      }
    }

    // Calculate amount
    let amount = 0;
    let prorated = false;
    if (profile.billing_rate_type === "per_day") {
      amount = profile.rate_amount * daysInPeriod;
    } else if (profile.billing_rate_type === "per_month") {
      amount = profile.rate_amount;
    } else {
      amount = profile.rate_amount;
    }

    results.push({
      ...profile,
      skipped: false,
      amount,
      prorated,
      days: daysInPeriod,
      resident: residentMap[profile.resident_id],
      billingStart: billingPeriodStart,
      billingEnd: billingPeriodEnd,
    });
  }

  return { results, errors };
}

export default function InvoiceAutomation() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("recurring_billing");
  const [billingMonth, setBillingMonth] = useState(startOfMonth(new Date()));
  const [confirmRun, setConfirmRun] = useState(false);
  const [previewData, setPreviewData] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const periodStart = format(billingMonth, "yyyy-MM-dd");
  const periodEnd = format(endOfMonth(billingMonth), "yyyy-MM-dd");

  const { data: profiles = [] } = useQuery({ queryKey: ["billing-profiles"], queryFn: () => base44.entities.ResidentBillingProfile.list() });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: runs = [] } = useQuery({ queryKey: ["invoice-runs"], queryFn: () => base44.entities.InvoiceRun.list("-created_date") });

  const activeProfiles = profiles.filter(p => p.status === "Active");

  // Alert panels
  const nearCap = profiles.filter(p => p.profile_type === "recuperative" && p.max_days_allowed && ((p.days_consumed || 0) / p.max_days_allowed) >= 0.8);
  const awaitingAuth = profiles.filter(p => p.status === "Pending Authorization" || p.conversion_status === "pending_authorization");
  const inactiveLongTerm = profiles.filter(p => p.profile_type === "long_term" && p.status === "Inactive" && !p.authorization_start_date);

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);

  const runMutation = useMutation({
    mutationFn: async () => {
      const run = await base44.entities.InvoiceRun.create({
        billing_period_start: periodStart,
        billing_period_end: periodEnd,
        run_type: "manual",
        status: "running",
        triggered_by: "user",
      });

      const { results, errors } = runInvoiceEngine(activeProfiles, residents, periodStart, periodEnd, false);
      const toCreate = results.filter(r => !r.skipped);
      const skipped = results.filter(r => r.skipped);

      const invoiceIds = [];
      for (const item of toCreate) {
        const inv = await base44.entities.AccountingInvoice.create({
          llc_id: item.llc_id,
          customer_id: item.accounting_customer_id,
          resident_id: item.resident_id,
          billing_profile_id: item.id,
          date: periodStart,
          due_date: periodEnd,
          terms: "net_30",
          subtotal: item.amount,
          tax: 0,
          total: item.amount,
          balance: item.amount,
          status: "open",
          notes: `Billing period ${periodStart} to ${periodEnd}`,
        });
        invoiceIds.push(inv.id);
      }

      await base44.entities.InvoiceRun.update(run.id, {
        status: errors.length > 0 && invoiceIds.length === 0 ? "failed" : "completed",
        invoices_generated: invoiceIds.length,
        invoices_skipped: skipped.length,
        profiles_processed: results.length,
        invoice_ids: invoiceIds,
        errors,
        completed_at: new Date().toISOString(),
      });

      return { generated: invoiceIds.length, skipped: skipped.length, errors };
    },
    onSuccess: ({ generated, skipped, errors }) => {
      qc.invalidateQueries({ queryKey: ["invoice-runs"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      setConfirmRun(false);
      toast({
        title: `Run complete — ${generated} invoice${generated !== 1 ? "s" : ""} generated`,
        description: skipped > 0 ? `${skipped} skipped` : undefined,
      });
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function handlePreview() {
    setPreviewLoading(true);
    const { results, errors } = runInvoiceEngine(activeProfiles, residents, periodStart, periodEnd, true);
    setPreviewData({ results, errors });
    setPreviewLoading(false);
  }

  return (
    <div>
      <PageHeader title="Invoice Automation" description="Monthly billing engine — generate invoices from active billing profiles" />

      {/* Alert panels */}
      {nearCap.length > 0 && (
        <div className="mb-3 p-3 bg-orange-50 border border-orange-200 rounded-lg flex items-center gap-2 text-sm text-orange-800">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <strong>{nearCap.length}</strong>&nbsp;recuperative profile{nearCap.length > 1 ? "s" : ""} nearing day cap
        </div>
      )}
      {awaitingAuth.length > 0 && (
        <div className="mb-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg flex items-center gap-2 text-sm text-yellow-800">
          <Clock className="w-4 h-4 shrink-0" />
          <strong>{awaitingAuth.length}</strong>&nbsp;profile{awaitingAuth.length > 1 ? "s" : ""} awaiting authorization — billing paused
        </div>
      )}
      {inactiveLongTerm.length > 0 && (
        <div className="mb-3 p-3 bg-blue-50 border border-blue-200 rounded-lg flex items-center gap-2 text-sm text-blue-700">
          <Clock className="w-4 h-4 shrink-0" />
          <strong>{inactiveLongTerm.length}</strong>&nbsp;inactive long-term profile{inactiveLongTerm.length > 1 ? "s" : ""} with no authorization date
        </div>
      )}

      {/* Month navigator + actions */}
      <Card className="mb-5">
        <CardContent className="p-4">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-3">
              <button onClick={() => setBillingMonth(m => subMonths(m, 1))} className="p-1.5 rounded-md hover:bg-muted">
                <ChevronLeft className="w-4 h-4" />
              </button>
              <p className="text-lg font-semibold w-36 text-center">{format(billingMonth, "MMMM yyyy")}</p>
              <button onClick={() => setBillingMonth(m => addMonths(m, 1))} className="p-1.5 rounded-md hover:bg-muted">
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <div className="text-sm text-muted-foreground">
              {activeProfiles.length} active billing profiles
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={handlePreview} disabled={previewLoading}>
                <Eye className="w-3.5 h-3.5 mr-1.5" />{previewLoading ? "Previewing..." : "Preview Run"}
              </Button>
              <Button size="sm" onClick={() => setConfirmRun(true)}>
                <Play className="w-3.5 h-3.5 mr-1.5" />Run Now
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Tabs */}
      <div className="flex gap-1 mb-4 border-b border-border">
        {["recurring_billing", "overview", "auth_alerts", "run_history"].map(tab => (
          <button key={tab} onClick={() => setActiveTab(tab)}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors capitalize flex items-center gap-1.5 ${activeTab === tab ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {tab === "recurring_billing" && <Zap className="w-3.5 h-3.5" />}
            {tab === "auth_alerts" ? `Auth Alerts${awaitingAuth.length > 0 ? ` (${awaitingAuth.length})` : ""}` : tab.replace(/_/g, " ")}
          </button>
        ))}
      </div>

      {/* Recurring Billing Tab */}
      {activeTab === "recurring_billing" && (
        <RecurringBillingPanel />
      )}

      {/* Preview table */}
      {previewData && activeTab === "overview" && (
        <Card className="mb-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Preview — {format(billingMonth, "MMMM yyyy")}</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resident</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Payer</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead>Days</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {previewData.results.map((r, i) => (
                  <TableRow key={i} className={r.skipped ? "opacity-50" : ""}>
                    <TableCell className="text-sm font-medium">
                      {r.resident ? `${r.resident.first_name} ${r.resident.last_name}` : "—"}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`text-xs ${PROFILE_TYPE_COLORS[r.profile_type]}`}>
                        {r.profile_type?.replace(/_/g," ")}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.payer_name || "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{periodStart} – {periodEnd}</TableCell>
                    <TableCell className="text-sm">{r.days || "—"}</TableCell>
                    <TableCell className="text-right font-semibold text-sm">
                      {!r.skipped ? `$${(r.amount || 0).toFixed(2)}` : "—"}
                    </TableCell>
                    <TableCell>
                      {r.skipped
                        ? <Badge variant="outline" className="text-xs bg-gray-100 text-gray-600">{r.reason}</Badge>
                        : <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200"><CheckCircle2 className="w-3 h-3 mr-1" />Generate</Badge>
                      }
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Auth Alerts Tab */}
      {activeTab === "auth_alerts" && (
        <Card>
          <CardContent className="p-0">
            {awaitingAuth.length === 0 ? (
              <div className="py-10 text-center text-muted-foreground text-sm">No profiles awaiting authorization</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Resident</TableHead>
                    <TableHead>Profile Type</TableHead>
                    <TableHead>Days Remaining</TableHead>
                    <TableHead>Alert Level</TableHead>
                    <TableHead>Days Consumed</TableHead>
                    <TableHead>Cap</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {awaitingAuth.map(p => {
                    const res = residentMap[p.resident_id];
                    const remaining = p.max_days_allowed ? (p.max_days_allowed - (p.days_consumed || 0)) : null;
                    const level = remaining === null ? "N/A"
                      : remaining <= 0 ? "Expired"
                      : remaining <= 7 ? "Urgent"
                      : remaining <= 15 ? "Escalation"
                      : "Early Warning";
                    const levelColor = { Expired: "text-red-600", Urgent: "text-red-500", Escalation: "text-orange-600", "Early Warning": "text-yellow-600", "N/A": "text-muted-foreground" }[level];
                    return (
                      <TableRow key={p.id}>
                        <TableCell className="font-medium text-sm">{res ? `${res.first_name} ${res.last_name}` : "—"}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className={`text-xs ${PROFILE_TYPE_COLORS[p.profile_type]}`}>{p.profile_type?.replace(/_/g," ")}</Badge>
                        </TableCell>
                        <TableCell className={`font-bold ${levelColor}`}>{remaining !== null ? remaining + "d" : "—"}</TableCell>
                        <TableCell><span className={`text-xs font-medium ${levelColor}`}>{level}</span></TableCell>
                        <TableCell className="text-sm">{p.days_consumed || 0}</TableCell>
                        <TableCell className="text-sm">{p.max_days_allowed || "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Run History Tab */}
      {activeTab === "run_history" && (
        <Card>
          <CardContent className="p-0">
            {runs.length === 0 ? (
              <div className="py-10 text-center text-muted-foreground text-sm">No runs yet</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Period</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Generated</TableHead>
                    <TableHead>Skipped</TableHead>
                    <TableHead>Errors</TableHead>
                    <TableHead>Triggered By</TableHead>
                    <TableHead>Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.slice(0, 30).map(run => (
                    <TableRow key={run.id}>
                      <TableCell className="text-xs text-muted-foreground">
                        {run.billing_period_start} – {run.billing_period_end}
                      </TableCell>
                      <TableCell><Badge variant="outline" className="text-xs capitalize">{run.run_type}</Badge></TableCell>
                      <TableCell>
                        <Badge variant="outline" className={`text-xs capitalize ${RUN_STATUS_COLORS[run.status] || ""}`}>{run.status}</Badge>
                      </TableCell>
                      <TableCell className="text-sm font-semibold text-emerald-600">{run.invoices_generated ?? "—"}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{run.invoices_skipped ?? "—"}</TableCell>
                      <TableCell className="text-sm text-red-600">{run.errors?.length || 0}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{run.triggered_by || "—"}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {run.completed_at ? format(parseISO(run.completed_at), "MMM d, yyyy HH:mm") : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Confirm Run Dialog */}
      <Dialog open={confirmRun} onOpenChange={setConfirmRun}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Run Invoice Engine</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            This will generate invoices for <strong>{format(billingMonth, "MMMM yyyy")}</strong> from <strong>{activeProfiles.length}</strong> active billing profiles. Existing invoices for this period will be skipped.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmRun(false)}>Cancel</Button>
            <Button onClick={() => runMutation.mutate()} disabled={runMutation.isPending}>
              {runMutation.isPending ? "Running..." : "Confirm Run"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}