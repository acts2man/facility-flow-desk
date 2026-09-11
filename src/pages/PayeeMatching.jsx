import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { canAccess } from "@/lib/permissions";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import {
  PlayCircle, CheckCircle2, AlertTriangle, HelpCircle, ShieldAlert,
  ChevronRight, ExternalLink,
} from "lucide-react";

function fmtMoney(n) {
  return Number(n || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
}
function fmtDate(d) {
  if (!d) return "—";
  try { return format(parseISO(d), "MMM d, yyyy"); } catch { return d; }
}

const MECH_LABEL = {
  check: "Check #",
  ach_tail: "ACH tail",
  name_alias: "Name (alias)",
  name_exact: "Name (exact)",
  name_fuzzy: "Name (fuzzy)",
  manual_pick: "Manual",
};

const NAME_MECHANISMS = new Set(["name_alias", "name_exact", "name_fuzzy"]);

export default function PayeeMatching() {
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();
  const allowed = canAccess(functionalRole, user?.role, "/payee-matching");

  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState(null);
  const [reviewPicks, setReviewPicks] = useState({}); // tx_id -> vendor_id
  const [reviewApplied, setReviewApplied] = useState(new Set()); // tx_ids done

  const confident = useMemo(() => (preview?.results || []).filter(r => r.state === "confident"), [preview]);
  const needsReview = useMemo(() => (preview?.results || []).filter(r => r.state === "needs_review"), [preview]);
  const unmatched = useMemo(() => (preview?.results || []).filter(r => r.state === "unmatched"), [preview]);

  if (!allowed) {
    return (
      <div className="p-8 max-w-2xl mx-auto">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="w-4 h-4 text-destructive" />
              Access denied
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            You don't have access to payee matching.
          </CardContent>
        </Card>
      </div>
    );
  }

  const runPreview = async () => {
    setPreviewing(true);
    try {
      const res = await base44.functions.invoke("runPayeeAutoMatch", { dry_run: true });
      setPreview(res?.data || null);
      setReviewPicks({});
      setReviewApplied(new Set());
      toast({ title: `Scanned ${res?.data?.scanned ?? 0} transactions` });
    } catch (err) {
      toast({ title: "Preview failed", description: err?.message, variant: "destructive" });
    } finally {
      setPreviewing(false);
    }
  };

  const applyAllConfident = async () => {
    if (confident.length === 0) return;
    setApplying(true);
    try {
      const ids = confident.map(r => r.transaction_id);
      const res = await base44.functions.invoke("runPayeeAutoMatch", {
        bank_transaction_ids: ids,
        dry_run: false,
      });
      const committed = res?.data?.committed?.length || 0;
      const partial = res?.data?.partial_failures?.length || 0;
      toast({
        title: `Applied ${committed} confident match${committed === 1 ? "" : "es"}`,
        description: partial > 0 ? `${partial} partial failure(s) — see console.` : undefined,
        variant: partial > 0 ? "destructive" : "default",
      });
      if (partial > 0) console.warn("[PayeeMatching] partial_failures:", res?.data?.partial_failures);
      await runPreview();
    } catch (err) {
      toast({ title: "Apply failed", description: err?.message, variant: "destructive" });
    } finally {
      setApplying(false);
    }
  };

  const applyOneReview = async (txnId, row) => {
    const pickKey = reviewPicks[txnId];
    if (!pickKey) return;
    // For check rows we encode the pick as "register:<register_id>"; for
    // ACH-tail rows it's "vendor:<vendor_id>". Lets the engine know whether
    // to also flip the register entry to cleared.
    const [kind, id] = String(pickKey).split(":");
    const body = { bank_transaction_ids: [txnId], dry_run: false };
    if (kind === "register") body.force_register_id = id;
    else if (kind === "vendor") body.force_vendor_id = id;
    else return;
    // Learning step — only for name-match resolutions. Check/ACH picks
    // already have their own confident match key (register entry / tail)
    // so no alias is learned for those.
    if (row && NAME_MECHANISMS.has(row.mechanism) && kind === "vendor") {
      body.learn_alias_from_description = true;
    }
    try {
      const res = await base44.functions.invoke("runPayeeAutoMatch", body);
      if (res?.data?.success) {
        setReviewApplied(prev => new Set([...prev, txnId]));
        toast({ title: "Match applied" });
      } else {
        toast({ title: "Apply failed", description: res?.data?.error, variant: "destructive" });
      }
    } catch (err) {
      toast({ title: "Apply failed", description: err?.message, variant: "destructive" });
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold">Payee Matching</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Link outbound bank transactions to vendors via check # and ACH tail. Confident matches apply in bulk; ambiguous ones wait for your pick.
          </p>
        </div>
        <Button onClick={runPreview} disabled={previewing} className="gap-1.5">
          <PlayCircle className="w-4 h-4" />
          {previewing ? "Scanning…" : preview ? "Re-run Scan" : "Run Scan"}
        </Button>
      </div>

      {!preview ? (
        <Card>
          <CardContent className="text-center py-16 text-sm text-muted-foreground">
            <HelpCircle className="w-8 h-8 mx-auto mb-3 opacity-40" />
            Click <strong>Run Scan</strong> to preview matches. Nothing is written until you apply.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {/* Summary */}
          <Card>
            <CardContent className="py-4">
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <span className="text-muted-foreground">Scanned <strong className="text-foreground">{preview.scanned}</strong></span>
                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Confident: {preview.by_state?.confident ?? 0}
                </Badge>
                <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5" /> Needs review: {preview.by_state?.needs_review ?? 0}
                </Badge>
                <Badge variant="outline" className="bg-slate-100 text-slate-600 border-slate-200 gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5" /> Unmatched: {preview.by_state?.unmatched ?? 0}
                </Badge>
              </div>
            </CardContent>
          </Card>

          {/* Confident */}
          <Card>
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Confident matches ({confident.length})
              </CardTitle>
              <Button
                size="sm"
                disabled={confident.length === 0 || applying}
                onClick={applyAllConfident}
              >
                {applying ? "Applying…" : `Apply all (${confident.length})`}
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {confident.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">No confident matches.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Via</TableHead>
                      <TableHead>→ Vendor</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {confident.map(r => (
                      <TableRow key={r.transaction_id}>
                        <TableCell className="text-sm">{fmtDate(r.transaction_date)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground max-w-md truncate">{r.description}</TableCell>
                        <TableCell className="text-right text-sm font-mono">{fmtMoney(r.amount)}</TableCell>
                        <TableCell className="text-xs">
                          <Badge variant="outline" className="text-[10px]">
                            {MECH_LABEL[r.mechanism] || r.mechanism}
                            {r.check_number ? ` ${r.check_number}` : ""}
                            {r.extracted_tail ? ` ••${r.extracted_tail}` : ""}
                            {r.extracted_name ? ` · ${r.extracted_name}` : ""}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-sm">{r.candidate_vendor_names?.[0] || "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {/* Needs review */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                Needs review ({needsReview.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {needsReview.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">Nothing to review.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Issue</TableHead>
                      <TableHead>Pick</TableHead>
                      <TableHead className="w-24" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {needsReview.map(r => {
                      const done = reviewApplied.has(r.transaction_id);
                      return (
                        <TableRow key={r.transaction_id} className={done ? "opacity-50" : ""}>
                          <TableCell className="text-sm">{fmtDate(r.transaction_date)}</TableCell>
                          <TableCell className="text-xs text-muted-foreground max-w-xs truncate">{r.description}</TableCell>
                          <TableCell className="text-right text-sm font-mono">{fmtMoney(r.amount)}</TableCell>
                          <TableCell className="text-xs text-amber-700 max-w-xs">{r.note}</TableCell>
                          <TableCell>
                            <Select
                              value={reviewPicks[r.transaction_id] || ""}
                              onValueChange={(v) => setReviewPicks(prev => ({ ...prev, [r.transaction_id]: v }))}
                              disabled={done}
                            >
                              <SelectTrigger className="w-[320px] h-8 text-xs"><SelectValue placeholder="Select candidate…" /></SelectTrigger>
                              <SelectContent>
                                {/* Ordered best-first by run_payee_auto_match / find_payee_matches
                                    (candidate_scores mirrors this order — see
                                    supabase/migrations/20260911143716_shared_payee_matching_engine.sql).
                                    Rank badge (#1, #2, …) plus the raw score make the ranking visible
                                    instead of just an unordered "ambiguous" list. */}
                                {(r.candidate_vendor_ids || []).map((vid, idx) => {
                                  // For check rows we have a register id per candidate; key the pick
                                  // on that so the engine flips the right register entry to cleared
                                  // even when two candidates share the same vendor.
                                  const regId = r.candidate_register_ids?.[idx];
                                  const value = regId ? `register:${regId}` : `vendor:${vid}`;
                                  const score = r.candidate_scores?.[idx];
                                  return (
                                    <SelectItem key={value} value={value}>
                                      #{idx + 1} {r.candidate_vendor_names?.[idx] || vid}
                                      {score != null ? ` (${score}%)` : ""}
                                    </SelectItem>
                                  );
                                })}
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell>
                            {done ? (
                              <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px] gap-1">
                                <CheckCircle2 className="w-3 h-3" /> Applied
                              </Badge>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!reviewPicks[r.transaction_id]}
                                onClick={() => applyOneReview(r.transaction_id, r)}
                              >
                                Apply
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {/* Unmatched */}
          <Card>
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-muted-foreground" />
                Unmatched ({unmatched.length})
              </CardTitle>
              <a
                href="/expense-coding"
                className="text-xs text-primary inline-flex items-center gap-1 hover:underline"
              >
                Open /expense-coding for manual coding
                <ExternalLink className="w-3 h-3" />
              </a>
            </CardHeader>
            <CardContent className="p-0">
              {unmatched.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">No unmatched transactions.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Reason</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {unmatched.map(r => (
                      <TableRow key={r.transaction_id}>
                        <TableCell className="text-sm">{fmtDate(r.transaction_date)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground max-w-md truncate">{r.description}</TableCell>
                        <TableCell className="text-right text-sm font-mono">{fmtMoney(r.amount)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{r.note}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {/* Partial failures */}
          {preview.partial_failures?.length > 0 && (
            <Card className="border-destructive/40 bg-destructive/5">
              <CardHeader className="pb-3">
                <CardTitle className="text-base text-destructive">Partial failures ({preview.partial_failures.length})</CardTitle>
              </CardHeader>
              <CardContent className="text-xs space-y-1.5">
                {preview.partial_failures.map((p, i) => (
                  <div key={i} className="font-mono">
                    <Badge variant="outline" className="text-[10px] mr-2">{p.stage}</Badge>
                    txn {p.transaction_id} · {p.error}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}