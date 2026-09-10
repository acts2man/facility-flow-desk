import React, { useEffect, useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { ArrowLeftRight, CheckCircle2, ChevronDown, ChevronRight, Copy, Layers, Link2, Loader2, Sparkles, Wallet, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import EmptyState from "@/components/EmptyState";
import { llcDisplayName } from "@/lib/llcDisplayNames";
import {
  summarizeSelection, runReadyToReconcileBatch, readyItemId, countReadyDeposits, CLUSTER_PAIRING,
} from "@/lib/readyToReconcile";
import { UNAMBIGUOUS_NEAR_DAYS, UNAMBIGUOUS_CLEAR_DAYS } from "@/lib/reconcileGrouping";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDate(d) {
  if (!d) return "—";
  try { return format(parseISO(String(d)), "MMM d, yyyy"); } catch { return String(d); }
}

// Signed deposit-minus-card gap, spelled out so the direction can't be read
// backwards: "+3d" = the bank credited it three days after the card's date.
function gapLabel(dayGap) {
  if (typeof dayGap !== "number" || Number.isNaN(dayGap)) return "—";
  if (dayGap === 0) return "same day";
  const n = Math.abs(dayGap);
  return `${dayGap > 0 ? "+" : "−"}${n}d`;
}
function gapTitle(dayGap) {
  if (typeof dayGap !== "number" || Number.isNaN(dayGap)) return "";
  if (dayGap === 0) return "Same day as the deposit";
  const n = Math.abs(dayGap);
  return `Deposited ${n} day${n === 1 ? "" : "s"} ${dayGap > 0 ? "after" : "before"} the posted date`;
}

/**
 * "Ready to reconcile" — the review-and-approve batch.
 *
 * Every row here passed unambiguousReconcileCard against the SAME LLC-scoped
 * pool the Reconcile dialog shows, so the operator's job is to scan and UNTICK
 * anything that looks wrong — not to tick a hundred boxes. Nothing runs until
 * "Reconcile selected" is clicked; the run calls the existing
 * reconcile_deposit_to_payments RPC once per deposit, sequentially, and keeps
 * going past individual failures.
 *
 * A balanced IDENTICAL CLUSTER (planBalancedClusters: N same-day same-amount
 * deposits against exactly N matching cards) is ONE collapsible row that ticks
 * and unticks as a unit — never partially. It is labelled by how its sides
 * were paired: "matched by reference" when each deposit's bank description
 * names its card's reference, "identical — order doesn't matter" when nothing
 * distinguishes either side, or "same resident — order doesn't matter" when
 * the bank distinguishes the transfers but every payment is one resident's
 * with no reference to pair against. Expanding it shows both sides.
 *
 * Props
 *   items          planReadyToReconcile output (already LLC-filtered, sorted);
 *                  single items and cluster items
 *   isLoading      pool still loading
 *   residentById   id -> resident, for names
 *   llcLabel       llc_id -> legal name
 *   loadPool       async () => fresh { payments, pniTransactions }
 *   loadDeposits   async (ids) => fresh bank_transaction rows (optional)
 *   reconcile      async (deposit, { paymentIds, pniIds }) => RPC jsonb
 *   onRunComplete  ({ succeeded, failed }) => void  (invalidate queries)
 *   onOpenReconcile(deposit)  open the normal Reconcile dialog for a failure
 */
export default function ReadyToReconcilePanel({
  items = [],
  isLoading = false,
  residentById,
  llcLabel,
  loadPool,
  loadDeposits,
  reconcile,
  onRunComplete,
  onOpenReconcile,
}) {
  // Selection is stored as the UNTICKED set: every row is ticked by default,
  // and a row that newly appears (after a refetch) is ticked too. A deliberate
  // untick sticks for as long as that deposit stays in the list.
  const [unticked, setUnticked] = useState(() => new Set());
  const [expanded, setExpanded] = useState(() => new Set());
  const [progress, setProgress] = useState(null);   // { done, total, current } while running
  const [summary, setSummary] = useState(null);     // { succeeded, failed, total } after a run

  const itemIds = useMemo(() => new Set(items.map(readyItemId)), [items]);
  const readyCount = useMemo(() => countReadyDeposits(items), [items]);
  // Drop stale unticks for deposits that have left the list, so the set can't
  // grow without bound across refetches.
  useEffect(() => {
    setUnticked(prev => {
      const next = new Set([...prev].filter(id => itemIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [itemIds]);

  // Deposit ids and cluster keys — a cluster is one tick.
  const selectedIds = useMemo(
    () => new Set(items.map(readyItemId).filter(id => !unticked.has(id))),
    [items, unticked],
  );
  const { count: selectedCount, total: selectedTotal } = useMemo(
    () => summarizeSelection(items, selectedIds),
    [items, selectedIds],
  );
  const isRunning = !!progress;

  const toggle = (id) => setUnticked(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const setAll = (ticked) => setUnticked(ticked ? new Set() : new Set(items.map(readyItemId)));
  const allTicked = items.length > 0 && selectedIds.size === items.length;
  const someTicked = selectedIds.size > 0 && selectedIds.size < items.length;
  const toggleExpand = (id) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const residentName = (rid) => {
    const r = residentById?.[rid];
    if (!r) return "Unknown resident";
    return `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unnamed resident";
  };
  const cardResidents = (card) => {
    const seen = new Set();
    const names = [];
    for (const m of card.members || []) {
      const n = residentName(m.row?.resident_id);
      if (!seen.has(n)) { seen.add(n); names.push(n); }
    }
    return names;
  };
  const llcName = (id) => llcDisplayName({ llc_id: id, name: llcLabel?.(id) });

  const run = async () => {
    if (isRunning || selectedCount === 0) return;
    setSummary(null);
    setProgress({ done: 0, total: selectedCount, current: null });
    let result;
    try {
      result = await runReadyToReconcileBatch({
        items,
        selectedIds,
        loadPool,
        loadDeposits,
        reconcile,
        onProgress: (p) => setProgress({ ...p }),
      });
    } catch (err) {
      // Only the up-front pool read can throw here (per-deposit errors are
      // collected, never thrown). Report it as a run that never started.
      result = {
        succeeded: [],
        failed: [],
        total: selectedCount,
        aborted: err?.message || "Could not load a fresh candidate pool. Nothing was reconciled.",
      };
    }
    setProgress(null);
    setSummary(result);
    if (typeof onRunComplete === "function") onRunComplete(result);
  };

  // A group card's members, shown under the row on expand — same composition
  // the Reconcile dialog reveals.
  const renderMembers = (card) => (
    <div className="space-y-1.5 py-1">
      {(card.members || []).map(m => {
        const isPni = m.kind === "pni";
        const row = m.row || {};
        const date = isPni ? row.transaction_date : row.payment_date;
        return (
          <div key={`${m.kind}:${m.id}`} className="flex items-center gap-2 text-xs rounded border bg-white px-2 py-1.5">
            {isPni
              ? <Wallet className="w-3.5 h-3.5 text-violet-600 shrink-0" />
              : <Link2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
            <span className="font-medium truncate">{residentName(row.resident_id)}</span>
            {isPni && <Badge className="bg-violet-100 text-violet-700 text-[10px] shrink-0">PNI reimbursement</Badge>}
            <span className="text-muted-foreground">{fmtDate(date)}</span>
            {(m.ref) && <span className="text-muted-foreground">· Ref {m.ref}</span>}
            {!isPni && row.method && <span className="text-muted-foreground">· {row.method}</span>}
            <span className={`ml-auto font-semibold ${isPni ? "text-violet-700" : ""}`}>{fmt(m.amount)}</span>
          </div>
        );
      })}
    </div>
  );

  // A balanced identical cluster, expanded: both sides, pair by pair, so the
  // operator can see the counts match and — when paired by reference — the
  // shared reference that links each pair.
  const renderClusterPairs = (cluster) => {
    const byRef = cluster.pairing === CLUSTER_PAIRING.REFERENCE;
    return (
      <div className="space-y-1.5 py-1">
        <div className="grid grid-cols-[1fr_auto_1fr] gap-2 px-1 text-[10px] uppercase tracking-wide text-muted-foreground">
          <span>{cluster.count} deposits</span>
          <span />
          <span>{cluster.cards.length} matching {cluster.cards.every(c => c.pniCount > 0 && c.paymentCount === 0) ? "PNI rows" : "payments"}</span>
        </div>
        {cluster.pairs.map(({ deposit, card, ref }) => (
          <div key={deposit.id} className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded border bg-white px-2 py-1.5 text-xs">
            <div className="min-w-0">
              <div className="truncate" title={deposit.description || ""}>{deposit.description || "—"}</div>
              <div className="text-muted-foreground">
                {fmtDate(deposit.transaction_date)}{deposit.check_number ? ` · Ref ${deposit.check_number}` : ""} · <span className="font-semibold text-emerald-600">+{fmt(deposit.amount)}</span>
              </div>
            </div>
            <div className="flex flex-col items-center text-[10px] text-muted-foreground" title={byRef ? `Both sides carry ${ref}` : "Any pairing gives the same result"}>
              <ArrowLeftRight className={`w-3.5 h-3.5 ${byRef ? "text-sky-600" : "text-slate-400"}`} />
              {byRef ? <span className="font-mono text-sky-800">{ref}</span> : <span>any order</span>}
            </div>
            <div className="min-w-0">{renderMembers(card)}</div>
          </div>
        ))}
      </div>
    );
  };

  const renderClusterRow = (it) => {
    const ticked = selectedIds.has(it.key);
    const open = expanded.has(it.key);
    const byRef = it.pairing === CLUSTER_PAIRING.REFERENCE;
    const sameResident = it.pairing === CLUSTER_PAIRING.SAME_RESIDENT;
    const names = [...new Set(it.cards.flatMap(cardResidents))];
    const hasPni = it.cards.some(c => c.pniCount > 0);
    const cardRefs = [...new Set(it.cards.map(c => c.ref).filter(Boolean))];
    const first = it.deposits[0];
    return (
      <React.Fragment key={it.key}>
        <TableRow className={`${ticked ? "" : "opacity-60"} bg-sky-50/40`} data-cluster={it.pairing}>
          <TableCell>
            <input
              type="checkbox"
              checked={ticked}
              onChange={() => toggle(it.key)}
              disabled={isRunning}
              aria-label={`Reconcile ${it.count} identical deposits of ${fmt(it.amount)} on ${fmtDate(it.date)} as one unit`}
            />
          </TableCell>
          <TableCell className="text-xs whitespace-nowrap">{llcName(it.llcId)}</TableCell>
          <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{fmtDate(it.date)}</TableCell>
          <TableCell className="text-right whitespace-nowrap">
            <div className="font-semibold text-sm text-emerald-600">+{fmt(it.total)}</div>
            <div className="text-[11px] text-muted-foreground">{it.count} × {fmt(it.amount)}</div>
          </TableCell>
          <TableCell className="text-xs max-w-[16rem]">
            <div className="flex items-center gap-1.5 flex-wrap">
              <Copy className="w-3.5 h-3.5 text-sky-600 shrink-0" />
              <span className="font-medium">{it.count} identical deposits</span>
              {byRef ? (
                <Badge
                  className="bg-sky-100 text-sky-800 text-[10px] shrink-0"
                  title="Each deposit's bank description carries the reference on exactly one of the matching payments. Expand to see the shared reference on every pair."
                >
                  matched by reference
                </Badge>
              ) : sameResident ? (
                <Badge
                  className="bg-sky-100 text-sky-800 text-[10px] shrink-0"
                  title="These transfers all belong to one resident and the payments carry no reference to pair against. Which deposit links to which payment does not change the accounting."
                >
                  same resident — order doesn't matter
                </Badge>
              ) : (
                <Badge
                  className="bg-sky-100 text-sky-800 text-[10px] shrink-0"
                  title="Several transfers of the same amount arrived the same day and the CRM holds the same number of matching payments. They pair one-to-one; which goes with which makes no difference to the accounting."
                >
                  identical — order doesn't matter
                </Badge>
              )}
            </div>
            <div className="text-muted-foreground truncate mt-0.5" title={first?.description || ""}>{first?.description || "—"}</div>
          </TableCell>
          <TableCell className="text-xs max-w-[18rem]">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-medium">{it.cards.length} matching {hasPni ? "cards" : "payments"}</span>
              <span className="text-muted-foreground truncate">· {names.join(", ")}</span>
              {hasPni && <Badge className="bg-violet-100 text-violet-700 text-[10px] shrink-0">includes PNI</Badge>}
            </div>
            <button
              type="button"
              className="inline-flex items-center gap-0.5 text-sky-700 hover:underline mt-0.5"
              onClick={() => toggleExpand(it.key)}
            >
              {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              {open ? "Hide" : "Show"} both sides ({it.count} ↔ {it.cards.length})
            </button>
          </TableCell>
          <TableCell className="text-xs whitespace-nowrap">{fmtDate(it.date)}</TableCell>
          <TableCell className="text-xs whitespace-nowrap" title="Same day as the deposits">same day</TableCell>
          <TableCell className="text-xs whitespace-nowrap">
            {byRef ? "by reference" : (cardRefs.length === 1 ? cardRefs[0] : "—")}
          </TableCell>
        </TableRow>
        {open && (
          <TableRow className="bg-muted/20 hover:bg-muted/20">
            <TableCell />
            <TableCell colSpan={8}>{renderClusterPairs(it)}</TableCell>
          </TableRow>
        )}
      </React.Fragment>
    );
  };

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Each deposit below has <strong>exactly one</strong> posted card at its amount within{" "}
        {UNAMBIGUOUS_NEAR_DAYS} days, and nothing else at that amount within {UNAMBIGUOUS_CLEAR_DAYS} days,
        in its own LLC. A blue <strong>identical cluster</strong> row is several same-day transfers of
        one amount against exactly that many matching payments — it ticks as one unit and pairs
        one-to-one. Scan the pairs and <strong>untick anything that looks wrong</strong>. Nothing is
        linked until you click Reconcile selected; each deposit then goes through the same reconcile
        check as the dialog, one at a time.
      </p>

      {/* Running header + action. */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-emerald-50/50 px-3 py-2">
        <div className="text-sm">
          <strong>{selectedCount.toLocaleString()}</strong> selected · <strong>{fmt(selectedTotal)}</strong>
          <span className="text-xs text-muted-foreground"> of {readyCount.toLocaleString()} ready</span>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={isRunning || items.length === 0} onClick={() => setAll(true)}>
            Tick all
          </Button>
          <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={isRunning || items.length === 0} onClick={() => setAll(false)}>
            Untick all
          </Button>
          <Button
            size="sm"
            className="h-8 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={isRunning || selectedCount === 0}
            onClick={run}
          >
            {isRunning
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Reconciling…</>
              : <><Link2 className="w-3.5 h-3.5 mr-1.5" />Reconcile selected ({selectedCount})</>}
          </Button>
        </div>
      </div>

      {isRunning && (
        <div className="rounded-md border px-3 py-2 space-y-1.5" role="status" aria-live="polite">
          <div className="text-xs text-muted-foreground">
            Reconciling {Math.min(progress.done + 1, progress.total)} of {progress.total}…
            {progress.current && (
              <> {fmt(progress.current.amount)} · {fmtDate(progress.current.deposit.transaction_date)}</>
            )}
          </div>
          <Progress value={progress.total ? (progress.done / progress.total) * 100 : 0} />
        </div>
      )}

      {summary && (
        <div className={`rounded-md border px-3 py-2 text-sm space-y-2 ${
          summary.aborted ? "border-red-300 bg-red-50" : summary.failed.length ? "border-amber-300 bg-amber-50" : "border-emerald-300 bg-emerald-50"
        }`}>
          {summary.aborted ? (
            <p className="flex items-center gap-1.5 text-red-700">
              <XCircle className="w-4 h-4" /> {summary.aborted}
            </p>
          ) : (
            <p className="flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-700" />
              <strong>{summary.succeeded.length}</strong> reconciled
              {summary.failed.length > 0 && <>, <strong className="text-amber-800">{summary.failed.length}</strong> not reconciled</>}
              {" "}of {summary.total}.
            </p>
          )}
          {summary.failed.length > 0 && (
            <ul className="space-y-1 text-xs">
              {summary.failed.map(({ item, reason }) => (
                <li key={item.deposit.id} className="flex flex-wrap items-center gap-2 rounded border bg-white px-2 py-1.5">
                  <span className="font-medium">{fmt(item.amount)}</span>
                  <span className="text-muted-foreground">{fmtDate(item.deposit.transaction_date)} · {llcName(item.deposit.llc_id)}</span>
                  <span className="text-amber-800">— {reason}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-6 text-[11px] ml-auto"
                    onClick={() => onOpenReconcile?.(item.deposit)}
                  >
                    <Link2 className="w-3 h-3 mr-1" />Open Reconcile
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {items.length === 0 ? (
        <EmptyState
          icon={Sparkles}
          title="Nothing is unambiguous right now"
          description="No open deposit in this view has exactly one posted card at its amount within two days with nothing else at that amount nearby. Work the queue with Reconcile as usual."
        />
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Tick or untick every row"
                    checked={allTicked}
                    ref={el => { if (el) el.indeterminate = someTicked; }}
                    onChange={e => setAll(e.target.checked)}
                    disabled={isRunning}
                  />
                </TableHead>
                <TableHead>LLC</TableHead>
                <TableHead>Deposit</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Bank description</TableHead>
                <TableHead>Links to</TableHead>
                <TableHead>Posted</TableHead>
                <TableHead>Gap</TableHead>
                <TableHead>Ref / check #</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map(it => {
                if (it.kind === "cluster") return renderClusterRow(it);
                const { deposit: t, card } = it;
                const ticked = selectedIds.has(t.id);
                const isGroup = card.type === "group";
                // Inferred at read time from a shared check number + date
                // (legacy rows with no check_group_id) — say so, since the
                // operator is being asked to trust a grouping nobody recorded.
                const isDerived = isGroup && !!card.derived;
                const isPniOnly = card.pniCount > 0 && card.paymentCount === 0;
                const hasPni = card.pniCount > 0;
                const open = expanded.has(t.id);
                const names = cardResidents(card);
                return (
                  <React.Fragment key={t.id}>
                    <TableRow className={ticked ? "" : "opacity-60"}>
                      <TableCell>
                        <input
                          type="checkbox"
                          checked={ticked}
                          onChange={() => toggle(t.id)}
                          disabled={isRunning}
                          aria-label={`Reconcile ${fmt(it.amount)} on ${fmtDate(t.transaction_date)}`}
                        />
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap">{llcName(t.llc_id)}</TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{fmtDate(t.transaction_date)}</TableCell>
                      <TableCell className="text-right font-semibold text-sm text-emerald-600 whitespace-nowrap">+{fmt(it.amount)}</TableCell>
                      <TableCell className="text-xs max-w-[16rem]">
                        <div className="truncate" title={t.description || ""}>{t.description || "—"}</div>
                        {t.check_number && <div className="text-muted-foreground truncate">Ref: {t.check_number}</div>}
                      </TableCell>
                      <TableCell className="text-xs max-w-[18rem]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {isGroup && <Layers className={`w-3.5 h-3.5 shrink-0 ${isDerived ? "text-amber-600" : "text-emerald-600"}`} />}
                          <span className="font-medium truncate">{names.join(", ")}</span>
                          {isDerived && (
                            <Badge
                              className="bg-amber-100 text-amber-800 text-[10px] shrink-0"
                              title="These payments share a check number and date but were imported without a check group. Expand to confirm they belong together before reconciling."
                            >
                              grouped by check number
                            </Badge>
                          )}
                          {hasPni && (
                            <Badge className="bg-violet-100 text-violet-700 text-[10px] shrink-0">
                              {isPniOnly ? "PNI reimbursement" : "includes PNI"}
                            </Badge>
                          )}
                        </div>
                        {isGroup && (
                          <button
                            type="button"
                            className="inline-flex items-center gap-0.5 text-emerald-700 hover:underline mt-0.5"
                            onClick={() => toggleExpand(t.id)}
                          >
                            {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            {open ? "Hide" : "Show"} {card.members.length} member{card.members.length === 1 ? "" : "s"}
                            {" "}({card.paymentCount > 0 ? `${card.paymentCount} payment${card.paymentCount === 1 ? "" : "s"}` : ""}
                            {card.paymentCount > 0 && card.pniCount > 0 ? " + " : ""}
                            {card.pniCount > 0 ? `${card.pniCount} PNI` : ""})
                          </button>
                        )}
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap">{fmtDate(it.date)}</TableCell>
                      <TableCell className="text-xs whitespace-nowrap" title={gapTitle(it.dayGap)}>{gapLabel(it.dayGap)}</TableCell>
                      <TableCell className="text-xs whitespace-nowrap">{card.ref || "—"}</TableCell>
                    </TableRow>
                    {isGroup && open && (
                      <TableRow className="bg-muted/20 hover:bg-muted/20">
                        <TableCell />
                        <TableCell colSpan={8}>{renderMembers(card)}</TableCell>
                      </TableRow>
                    )}
                  </React.Fragment>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
