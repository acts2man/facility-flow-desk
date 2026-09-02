import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  HelpCircle,
  Info,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { supabase } from "@/lib/supabaseClient";
import {
  DISMISS_REASONS,
  confirmManualMatch,
  dismissRemittanceLine,
  fetchMatchCandidates,
  fetchRemittanceBatches,
  fetchReviewLines,
  groupReviewLines,
  isResolved,
  matchesSearch,
  parkRemittanceLine,
  summarizeReviewLines,
} from "@/lib/mastercareRemittanceReview";

/**
 * MasterCare Remittance Review — Screen 2 of the remittance workflow.
 *
 * The Import screen (Screen 1) leaves behind the lines the matcher could not
 * settle on its own. This screen is where a human settles them: pick the right
 * invoice from the ranked candidates the get_remittance_match_candidates() RPC
 * returns, or declare the line already-paid / duplicate / unidentifiable so it
 * stops asking.
 *
 * Confirming a picked invoice writes the promise_to_pay row exactly the way
 * the import does (same shape, same duplicate guard, always status
 * 'recorded'). A remittance line is money MasterCare has ALREADY SENT, so the
 * copy on this screen says the payment is APPLIED to an invoice — it never
 * calls it a promise, because nobody promised anything and nobody can break
 * it. The two "no match" outcomes only stamp the remittance row.
 *
 * Posting the cash is Screen 3, a later PR. Nothing here touches the billing
 * engine, invoice generation, or the report engine.
 */

const ALL_BATCHES = "__all__";

const money = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const TABS = [
  {
    key: "review",
    label: "Needs confirmation",
    blurb: "The matcher found more than one invoice that fits. Pick the right one.",
    empty: "No lines are waiting on a confirmation in this batch.",
  },
  {
    key: "unmatched",
    label: "Unmatched",
    blurb: "Nothing matched on last name + amount + period month. Pick an invoice or clear the line.",
    empty: "Nothing is unmatched in this batch.",
  },
  {
    key: "unidentified",
    label: "Can't identify",
    blurb:
      "MasterCare sent no usable resident name on these lines (the label is \"N/A …\"), so they can never auto-match. Pick the invoice by amount, or park the line.",
    empty: "Every line in this batch carries a usable resident name.",
  },
  {
    key: "resolved",
    label: "Resolved",
    blurb: "Already settled — matched to an invoice, or cleared with a reason.",
    empty: "Nothing has been resolved in this batch yet.",
  },
];

export default function MastercareRemittanceReview() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { user, isReadOnly } = useAuth();

  const userLabel =
    user?.full_name ||
    [user?.first_name, user?.last_name].filter(Boolean).join(" ") ||
    user?.email ||
    "unknown user";

  const [selectedBatch, setSelectedBatch] = useState(null); // null until batches load
  const [tab, setTab] = useState("review");
  const [search, setSearch] = useState("");

  // ── Batches ──────────────────────────────────────────────────────────────
  const {
    data: batches = [],
    isLoading: batchesLoading,
    error: batchesError,
  } = useQuery({
    queryKey: ["mc-remit-batches"],
    queryFn: fetchRemittanceBatches,
    staleTime: 60_000,
  });

  // Default to the newest reported_at once the list arrives.
  useEffect(() => {
    if (selectedBatch === null && batches.length > 0) setSelectedBatch(batches[0].importBatchId);
  }, [batches, selectedBatch]);

  const batchFilter = !selectedBatch || selectedBatch === ALL_BATCHES ? null : selectedBatch;

  // ── Lines ────────────────────────────────────────────────────────────────
  const {
    data: lines = [],
    isLoading: linesLoading,
    isFetching: linesFetching,
    error: linesError,
    refetch: refetchLines,
  } = useQuery({
    queryKey: ["mc-remit-review-lines", batchFilter || ALL_BATCHES],
    queryFn: () => fetchReviewLines(batchFilter),
    enabled: selectedBatch !== null,
    staleTime: 15_000,
  });

  const summary = useMemo(() => summarizeReviewLines(lines), [lines]);
  const groups = useMemo(() => groupReviewLines(lines), [lines]);

  const visible = useMemo(
    () => (groups[tab] || []).filter((l) => matchesSearch(l, search)),
    [groups, tab, search]
  );

  const invalidateAfterWrite = () => {
    qc.invalidateQueries({ queryKey: ["mc-remit-review-lines"] });
    qc.invalidateQueries({ queryKey: ["all-ptps"] });
    qc.invalidateQueries({ queryKey: ["case-ptps"] });
    qc.invalidateQueries({ queryKey: ["collection-cases"] });
    qc.invalidateQueries({ queryKey: ["report-ptps"] });
  };

  const confirmMutation = useMutation({
    mutationFn: ({ line, invoiceId }) => confirmManualMatch({ line, invoiceId, userLabel }),
    onSuccess: (res) => {
      invalidateAfterWrite();
      toast({
        title: "Line matched",
        description: res.promiseCreated
          ? `Payment applied to ${res.invoice?.number || "the chosen invoice"}` +
            (res.caseLinked === false ? " (not linked to a collection case)" : "")
          : `Matched to ${res.invoice?.number || "the chosen invoice"} · this payment was already recorded against it, so nothing was written`,
      });
    },
    onError: (err) =>
      toast({ title: "Could not match the line", description: err?.message || String(err), variant: "destructive" }),
  });

  const dismissMutation = useMutation({
    mutationFn: ({ line, reason }) => dismissRemittanceLine({ line, reason, userLabel }),
    onSuccess: (_res, vars) => {
      invalidateAfterWrite();
      toast({ title: "Line cleared", description: `${vars.reason} — nothing was applied to an invoice.` });
    },
    onError: (err) =>
      toast({ title: "Could not clear the line", description: err?.message || String(err), variant: "destructive" }),
  });

  const parkMutation = useMutation({
    mutationFn: ({ line }) => parkRemittanceLine({ line }),
    onSuccess: () => {
      invalidateAfterWrite();
      toast({ title: "Line parked", description: "Marked unidentified — nothing was applied to an invoice." });
    },
    onError: (err) =>
      toast({ title: "Could not park the line", description: err?.message || String(err), variant: "destructive" }),
  });

  const busy = confirmMutation.isPending || dismissMutation.isPending || parkMutation.isPending;
  const activeTab = TABS.find((t) => t.key === tab);
  const loadError = batchesError || linesError;

  return (
    <div className="space-y-4 pb-8">
      {/* ── Summary header ────────────────────────────────────────────────── */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">MasterCare remittance review</CardTitle>
          <p className="text-sm text-muted-foreground">
            Remittance lines the weekly import could not settle on its own. Match one to an invoice and the
            payment is applied to it for you; clear it and nothing is written but the reason.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <Label className="text-sm" htmlFor="mc-review-batch">Import batch</Label>
              <Select
                value={selectedBatch ?? ""}
                onValueChange={(v) => setSelectedBatch(v)}
                disabled={batchesLoading || batches.length === 0}
              >
                <SelectTrigger id="mc-review-batch" className="mt-1">
                  <SelectValue placeholder={batchesLoading ? "Loading batches…" : "No batches imported yet"} />
                </SelectTrigger>
                <SelectContent>
                  {batches.map((b) => (
                    <SelectItem key={b.importBatchId} value={b.importBatchId}>
                      {b.importBatchId}
                      {b.reportedAt ? ` · reported ${b.reportedAt}` : ""} · {b.lineCount} line
                      {b.lineCount === 1 ? "" : "s"}
                    </SelectItem>
                  ))}
                  <SelectItem value={ALL_BATCHES}>All batches</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="sm:col-span-2">
              <Label className="text-sm" htmlFor="mc-review-search">Search</Label>
              <div className="relative mt-1">
                <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="mc-review-search"
                  className="pl-8"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Resident label, amount, or confirmation #"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat
              label="Needing review"
              value={String(summary.unresolvedCount)}
              sub={`of ${summary.total} line${summary.total === 1 ? "" : "s"} in scope`}
            />
            <Stat label="Unresolved" value={money(summary.unresolvedTotal)} sub="still awaiting a decision" />
            <Stat label="Resolved" value={money(summary.resolvedTotal)} sub="matched or cleared" />
            <Stat
              label="Progress"
              value={`${summary.resolvedCount} of ${summary.total}`}
              sub={`resolved ${batchFilter ? "this batch" : "across all batches"}${summary.total > 0 ? ` · ${Math.round((summary.resolvedCount / summary.total) * 100)}%` : ""}`}
            />
          </div>

          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => refetchLines()} disabled={linesFetching}>
              {linesFetching ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4 mr-2" />
              )}
              Refresh
            </Button>
            {isReadOnly && (
              <span className="text-xs text-muted-foreground">
                Viewing as another user — actions are disabled.
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {loadError && (
        <Alert variant="destructive">
          <AlertTriangle className="w-4 h-4" />
          <AlertDescription className="text-sm">
            {loadError?.message || String(loadError)}
          </AlertDescription>
        </Alert>
      )}

      {/* ── Tabs ──────────────────────────────────────────────────────────── */}
      <Card>
        <CardHeader className="pb-3">
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="flex-wrap h-auto">
              {TABS.map((t) => (
                <TabsTrigger key={t.key} value={t.key}>
                  {t.label}
                  <Badge variant="secondary" className="ml-2 text-[10px]">
                    {(groups[t.key] || []).length}
                  </Badge>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <p className="text-sm text-muted-foreground pt-2">{activeTab?.blurb}</p>
          {tab === "unmatched" && (groups.unidentified || []).length > 0 && (
            <p className="text-xs text-muted-foreground">
              {(groups.unidentified || []).length} more unmatched line
              {(groups.unidentified || []).length === 1 ? " is" : "s are"} listed under{" "}
              <strong>Can't identify</strong> instead — MasterCare sent no usable name on{" "}
              {(groups.unidentified || []).length === 1 ? "it" : "them"}.
            </p>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {linesLoading || selectedBatch === null ? (
            <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground py-10">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading remittance lines…
            </div>
          ) : batches.length === 0 ? (
            <div className="text-sm text-muted-foreground border rounded-md bg-muted/30 p-6 text-center">
              No remittance has been imported yet. Import the weekly file on the{" "}
              <strong>Remittance</strong> tab first.
            </div>
          ) : visible.length === 0 ? (
            <div className="text-sm text-muted-foreground border rounded-md bg-muted/30 p-6 text-center">
              {search.trim()
                ? `No lines in this tab match “${search.trim()}”.`
                : activeTab?.empty}
            </div>
          ) : (
            visible.map((line) => (
              <RemittanceLineRow
                key={line.id}
                line={line}
                busy={busy}
                disabled={isReadOnly}
                onConfirm={(invoiceId) => confirmMutation.mutateAsync({ line, invoiceId })}
                onDismiss={(reason) => dismissMutation.mutateAsync({ line, reason })}
                onPark={() => parkMutation.mutateAsync({ line })}
              />
            ))
          )}

          {visible.length > 0 && search.trim() && (
            <p className="text-xs text-muted-foreground">
              Showing {visible.length} of {(groups[tab] || []).length} line
              {(groups[tab] || []).length === 1 ? "" : "s"} in this tab.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * One remittance line. The candidate list is loaded lazily — the RPC runs a
 * scored scan per line, so firing it for every row on mount would be wasteful
 * on a batch with dozens of leftovers.
 */
function RemittanceLineRow({ line, busy, disabled, onConfirm, onDismiss, onPark }) {
  const [expanded, setExpanded] = useState(false);
  const [picked, setPicked] = useState(null);
  const [reason, setReason] = useState(DISMISS_REASONS[0]);
  const [showReason, setShowReason] = useState(false);
  const [acting, setActing] = useState(false);

  // Same predicate the tabs bucket on, so a row never shows as settled in one
  // place and unsettled in the other (a 'none' with no reason on it is still
  // unresolved work, and keeps its Clear / Park buttons).
  const resolved = isResolved(line);

  const {
    data: candidates = [],
    isLoading: candidatesLoading,
    error: candidatesError,
  } = useQuery({
    queryKey: ["mc-remit-candidates", line.id],
    queryFn: () => fetchMatchCandidates(line.id),
    enabled: expanded,
    staleTime: 60_000,
  });

  // The invoice number behind the picked radio, for the confirm copy. Falls
  // back to a generic phrase when the RPC returned a candidate without one.
  const pickedInvoiceNumber = picked
    ? candidates.find((c) => c.invoice_id === picked)?.invoice_number || null
    : null;

  const run = async (fn) => {
    setActing(true);
    try {
      await fn();
      setExpanded(false);
      setPicked(null);
      setShowReason(false);
    } catch {
      // The mutation's onError toast is the user-facing report; the row just
      // stops spinning so the action can be retried.
    } finally {
      setActing(false);
    }
  };

  const locked = busy || acting || disabled;

  return (
    <div className="border rounded-md">
      <div className="p-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{line.invoice_label || "—"}</span>
            <span className="font-semibold">{money(line.amount)}</span>
            <Badge variant={line.mc_status === "Processed" ? "default" : "secondary"} className="text-[10px]">
              {line.mc_status || "unknown status"}
            </Badge>
            {resolved && (
              <Badge variant="outline" className="text-[10px] text-emerald-700 border-emerald-300">
                {line.match_status === "manual" ? "matched" : "cleared"}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Process date {line.process_date || "—"}
            {line.expected_arrival_date ? ` · expected ${line.expected_arrival_date}` : ""} ·{" "}
            <span className="font-mono">
              {line.batch_ref || "—"} / {line.confirmation_no || "—"}
            </span>
          </p>
          {line.matched_invoice_id && (
            <p className="text-xs text-muted-foreground">
              Current match: <MatchedInvoiceLabel invoiceId={line.matched_invoice_id} />
              {line.match_confidence ? ` · ${line.match_confidence} confidence` : ""}
            </p>
          )}
          {line.match_notes && (
            <p className="text-xs text-muted-foreground italic">{line.match_notes}</p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setExpanded((v) => !v)}
            disabled={locked}
          >
            {expanded ? <ChevronDown className="w-4 h-4 mr-1" /> : <ChevronRight className="w-4 h-4 mr-1" />}
            Pick invoice
          </Button>
          {!resolved && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowReason((v) => !v)}
                disabled={locked}
              >
                <Ban className="w-4 h-4 mr-1" />
                Already paid / duplicate
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => run(onPark)}
                disabled={locked}
                title="Mark unidentified and stop asking about this line"
              >
                <HelpCircle className="w-4 h-4 mr-1" />
                Park
              </Button>
            </>
          )}
          {acting && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
        </div>
      </div>

      {/* Reason picker for "already paid / duplicate" */}
      {showReason && !resolved && (
        <div className="border-t px-3 py-3 bg-muted/20 flex flex-wrap items-end gap-3">
          <div className="w-56">
            <Label className="text-xs">Reason</Label>
            <Select value={reason} onValueChange={setReason} disabled={locked}>
              <SelectTrigger className="mt-1 h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DISMISS_REASONS.map((r) => (
                  <SelectItem key={r} value={r}>{r}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button size="sm" onClick={() => run(() => onDismiss(reason))} disabled={locked}>
            Clear this line
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setShowReason(false)} disabled={locked}>
            Cancel
          </Button>
          <span className="text-xs text-muted-foreground">Nothing is applied to an invoice.</span>
        </div>
      )}

      {/* Candidate pick-list */}
      {expanded && (
        <div className="border-t px-3 py-3 space-y-3 bg-muted/10">
          {line.match_status === "manual" && (
            <Alert>
              <Info className="w-4 h-4" />
              <AlertDescription className="text-xs">
                This line is already matched and its payment is already recorded. Confirming a{" "}
                <strong>different</strong> invoice records the same money twice — void the first record on
                the collection case if you are correcting a mis-pick.
              </AlertDescription>
            </Alert>
          )}
          {candidatesLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
              <Loader2 className="w-4 h-4 animate-spin" />
              Finding candidate invoices…
            </div>
          ) : candidatesError ? (
            <Alert variant="destructive">
              <AlertTriangle className="w-4 h-4" />
              <AlertDescription className="text-sm">
                {candidatesError?.message || String(candidatesError)}
              </AlertDescription>
            </Alert>
          ) : candidates.length === 0 ? (
            <div className="text-sm text-muted-foreground border rounded-md bg-background p-4 text-center">
              No candidate invoices came back for this line. Clear it as already paid / duplicate, or park it
              until the invoice exists.
            </div>
          ) : (
            <>
              <div className="border rounded-md overflow-x-auto bg-background">
                <table className="w-full text-xs">
                  <thead className="bg-muted/50">
                    <tr className="text-left">
                      <th className="px-3 py-2 font-medium w-8" />
                      <th className="px-3 py-2 font-medium">Invoice #</th>
                      <th className="px-3 py-2 font-medium">Resident</th>
                      <th className="px-3 py-2 font-medium">Home</th>
                      <th className="px-3 py-2 font-medium">Period</th>
                      <th className="px-3 py-2 font-medium text-right">Balance</th>
                      <th className="px-3 py-2 font-medium">Why</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {candidates.map((c) => {
                      const isPicked = picked === c.invoice_id;
                      const isCurrent = line.matched_invoice_id === c.invoice_id;
                      return (
                        <tr
                          key={c.invoice_id}
                          className={`cursor-pointer ${isPicked ? "bg-primary/10" : "hover:bg-muted/40"}`}
                          onClick={() => !locked && setPicked(c.invoice_id)}
                        >
                          <td className="px-3 py-1.5">
                            <input
                              type="radio"
                              name={`candidate-${line.id}`}
                              checked={isPicked}
                              onChange={() => setPicked(c.invoice_id)}
                              disabled={locked}
                              aria-label={`Select invoice ${c.invoice_number}`}
                            />
                          </td>
                          <td className="px-3 py-1.5 font-mono">
                            {c.invoice_number || "—"}
                            {isCurrent && (
                              <Badge variant="outline" className="ml-2 text-[10px]">current</Badge>
                            )}
                          </td>
                          <td className="px-3 py-1.5">{c.resident_name || "—"}</td>
                          <td className="px-3 py-1.5">{c.home_name || "—"}</td>
                          <td className="px-3 py-1.5 whitespace-nowrap">
                            {c.period_start || "—"} → {c.period_end || "—"}
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            {money(c.invoice_balance)}
                            {Math.abs(c.invoice_balance - line.amount) > 0.005 && (
                              <span className="text-muted-foreground"> (remit {money(line.amount)})</span>
                            )}
                          </td>
                          <td className="px-3 py-1.5">
                            {c.match_reason || "—"}
                            {c.payer_label ? (
                              <span className="text-muted-foreground"> · {c.payer_label}</span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button size="sm" onClick={() => run(() => onConfirm(picked))} disabled={locked || !picked}>
                  <CheckCircle2 className="w-4 h-4 mr-1" />
                  Confirm match
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setExpanded(false); setPicked(null); }} disabled={locked}>
                  Cancel
                </Button>
                {/* Say what confirming actually does. This is money MasterCare
                    has already sent, so it is applied to an invoice — calling
                    it a "pending promise to pay" described a commitment that
                    never existed and nobody could keep or break. */}
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Info className="w-3 h-3" />
                  {picked
                    ? `Applies this payment to invoice ${pickedInvoiceNumber || "the chosen invoice"}.`
                    : "Pick an invoice to apply this payment to."}
                </span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The current match is stored as a bare invoice id. Resolving it to a number
 * is a one-row read, cached per invoice so a batch full of lines matched to
 * the same invoice only asks once.
 */
function MatchedInvoiceLabel({ invoiceId }) {
  const { data } = useQuery({
    queryKey: ["mc-remit-invoice-number", invoiceId],
    queryFn: async () => {
      const { data: row } = await supabase
        .from("accounting_invoice")
        .select("id, number")
        .eq("id", invoiceId)
        .maybeSingle();
      return row;
    },
    enabled: !!invoiceId,
    staleTime: 5 * 60 * 1000,
  });
  return <span className="font-mono">{data?.number || "invoice on file"}</span>;
}

function Stat({ label, value, sub }) {
  return (
    <div className="border rounded-md p-3">
      <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">{label}</p>
      <p className="text-xl font-bold mt-0.5 break-words">{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground mt-0.5">{sub}</p>}
    </div>
  );
}
