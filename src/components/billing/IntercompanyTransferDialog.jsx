import React, { useState, useEffect, useMemo, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/components/ui/use-toast";
import { Loader2, ArrowLeftRight, AlertCircle, Plus, Check, X, Copy, Trash2, Layers } from "lucide-react";
import { format, parseISO } from "date-fns";
import { createIntercompanyTransfer, updateIntercompanyTransfer } from "@/lib/intercompanyTransfer";
import { invoiceBalanceCap, isTransferOverCap, parseTransferAmount } from "@/lib/intercompanyTransferCap";
import { SETTLEMENT_APPLY, SETTLEMENT_CASH_ONLY, isCashOnly, cashOnlyProblems } from "@/lib/intercompanyTransferSettlement";
import { ictBankMemo, ictBankMemoMeta } from "@/lib/ictBankMemo";
import { genCheckGroupId, needsCheckGroupId } from "@/lib/checkGroupPosting";

// Reason categories are now a structured entity (intercompany_reason). The
// picker below writes reason_id; the free-text `reason` column becomes an
// optional details note. Sentinel value for the "＋ Add reason" select item.
const ADD_REASON_VALUE = "__add_reason__";
// Create-mode default category, matched by label against the active rows.
const DEFAULT_REASON_LABEL = "Paid into wrong bank account";

/**
 * IntercompanyTransferDialog — records (create) or amends (edit) a cross-LLC
 * payment that will be applied to an EXISTING invoice once the funds land
 * (status pending). Invoice/amount selection models PostPaymentSplitDialog.
 *
 * Props:
 *   open, onOpenChange
 *   resident      — optional; when provided the resident is locked (OM flow from
 *                   the resident Billing tab where the misrouted payment was noticed)
 *   editTarget    — optional; an existing pending intercompany_transfer row. When
 *                   provided the dialog runs in EDIT mode: fields pre-fill and the
 *                   resident is LOCKED (never changed on edit).
 *   onCreated     — optional callback after a successful create
 */
// Bank-account selector — the PRIMARY From/To control (replaces the old LLC
// dropdown). Each option is a single active bank account at an active LLC, so a
// single-LLC-two-accounts case (Sacramento Senior Care, LLC-0013 → …3809 + …1053)
// is distinguishable and inactive LLCs never appear. Binding value is the
// bank_account_id; the caller derives the llc_id from the chosen account.
function BankAccountSelect({ options, value, onChange, placeholder, disabled }) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger className="mt-1.5"><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>
        {options.map(o => (
          <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// Build an option object from a bank_account row + the LLC lookup. Label reads
// "Account Name (…last_four) · LLC-NNNN" (e.g.
// "Sacramento Senior Care LLC - Bed Lease (…1053) · LLC-0013").
function makeAccountOption(a, llcByCode) {
  return {
    id: a.id,
    bank_account_id: a.id,
    llc_id: a.llc_id,
    llc_name: (llcByCode[a.llc_id]?.name || a.llc_id || "").trim(),
    last_four: a.last_four || "",
    label: `${(a.account_name || "Account").trim()} (…${a.last_four || "----"}) · ${a.llc_id || "—"}`,
  };
}

// Sort option objects by LLC name, then last_four — a stable, human-scannable order.
function sortAccountOptions(opts) {
  return [...opts].sort((x, y) => {
    const n = x.llc_name.localeCompare(y.llc_name);
    return n !== 0 ? n : String(x.last_four).localeCompare(String(y.last_four));
  });
}

// Money formatter for the grouped create form.
function fmtGroupAmount(n) {
  return `$${Number(n || 0).toFixed(2)}`;
}

// ── Multi-invoice (grouped) create form ──────────────────────────────────────
// CREATE-ONLY, opt-in. Builds ONE transfer group spanning multiple invoices
// ACROSS MULTIPLE RESIDENTS, all sharing one destination LLC, one reason, one
// reference, and one check_group_id — so the resulting payments collapse into a
// single bank-reconciliation card. HARD RULE: one destination LLC per group,
// enforced by construction (the line picker only offers open/overdue invoices at
// the selected to_llc). Self-contained: it owns its own state + invoice query so
// the single-invoice path above stays byte-unchanged when the toggle is OFF.
function MultiInvoiceTransferForm({ llcs, accountOptions, accountLlcById, activeReasons, residents, facilityMap, onCreated, onClose }) {
  const { toast } = useToast();
  const today = format(new Date(), "yyyy-MM-dd");

  // From/To are BANK ACCOUNTS now. The account is the primary selection; its LLC
  // is derived (never picked separately). "One destination LLC per group" becomes
  // the stricter "one destination BANK ACCOUNT per group" — enforced by the single
  // to-account selector below.
  const [fromLlcId, setFromLlcId] = useState("");
  const [toLlcId, setToLlcId] = useState("");
  const [fromBankAccountId, setFromBankAccountId] = useState("");
  const [toBankAccountId, setToBankAccountId] = useState("");
  const [reasonId, setReasonId] = useState("");
  const [reasonDetails, setReasonDetails] = useState("");
  // Default kept SHORT so the auto-memo "MC MISAPPLIED - ICT <date>" (30 chars)
  // fits Chase's 35-char cap without truncation. Operators replace it with the
  // real check/deposit reference.
  const [reference, setReference] = useState(`ICT ${today}`);
  const [referenceDirty, setReferenceDirty] = useState(false);
  const [expectedTotal, setExpectedTotal] = useState("");
  // Each line: { invoiceId, amount } — amount kept as a string for the input.
  const [lines, setLines] = useState([]);
  const [addPick, setAddPick] = useState("");
  const [memoCopied, setMemoCopied] = useState(false);
  // Partial-failure record so the operator can see which lines were created.
  const [partial, setPartial] = useState(null);

  // Pick a bank account → set its id AND derive the side's llc_id from it.
  const onFromAccount = (id) => { setFromBankAccountId(id); setFromLlcId(accountLlcById[id] || ""); };
  const onToAccount = (id) => { setToBankAccountId(id); setToLlcId(accountLlcById[id] || ""); };

  // Default the shared reason to "Paid into wrong bank account" once reasons load.
  useEffect(() => {
    if (reasonId || activeReasons.length === 0) return;
    const def = activeReasons.find(r => r.label === DEFAULT_REASON_LABEL);
    if (def) setReasonId(def.id);
  }, [reasonId, activeReasons]);

  // Open/overdue invoices at the destination LLC, spanning ALL residents.
  const { data: llcInvoices = [], isFetching: invoicesFetching } = useQuery({
    queryKey: ["accounting-invoices", "by-llc", toLlcId, "ict-multi"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ llc_id: toLlcId }, "-date", 500),
    staleTime: 30000,
    enabled: !!toLlcId,
  });
  const openInvoices = useMemo(() => llcInvoices.filter(inv =>
    ["open", "overdue"].includes(inv.status) &&
    (inv.balance || 0) > 0 &&
    inv.invoice_type !== "credit_memo" &&
    inv.llc_id === toLlcId
  ), [llcInvoices, toLlcId]);
  const invoiceById = useMemo(() => Object.fromEntries(openInvoices.map(i => [i.id, i])), [openInvoices]);

  // Switching the destination LLC invalidates every line (they belong to the old
  // LLC's invoices) — clear them so a group can never mix destination LLCs.
  useEffect(() => { setLines([]); setAddPick(""); setPartial(null); }, [toLlcId]);

  const residentById = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const residentName = (rid) => {
    const r = residentById[rid];
    if (!r) return "Unknown resident";
    return `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unnamed resident";
  };

  const addedIds = useMemo(() => new Set(lines.map(l => l.invoiceId)), [lines]);
  const availableInvoices = useMemo(
    () => openInvoices.filter(inv => !addedIds.has(inv.id)),
    [openInvoices, addedIds]
  );

  const addLine = (invoiceId) => {
    const inv = invoiceById[invoiceId];
    if (!inv) return;
    setLines(prev => [...prev, { invoiceId, amount: String(inv.balance ?? "") }]);
    setAddPick("");
    setPartial(null);
  };
  const setLineAmount = (invoiceId, amount) =>
    setLines(prev => prev.map(l => (l.invoiceId === invoiceId ? { ...l, amount } : l)));
  const removeLine = (invoiceId) =>
    setLines(prev => prev.filter(l => l.invoiceId !== invoiceId));

  const llcLabel = (code) => {
    const llc = llcs.find(l => l.llc_id === code);
    return llc ? `${llc.name}${llc.llc_id ? ` (${llc.llc_id})` : ""}` : code;
  };

  // Per-line validity, mirroring the single-path entry cap: amount > 0 and
  // <= the invoice's CURRENT balance.
  const lineState = (l) => {
    const inv = invoiceById[l.invoiceId] || null;
    const amt = parseTransferAmount(l.amount);
    const cap = invoiceBalanceCap(inv);
    const overCap = isTransferOverCap(l.amount, inv);
    return { inv, amt, cap, overCap, valid: !!inv && amt > 0 && cap != null && !overCap };
  };

  const total = useMemo(
    () => lines.reduce((s, l) => s + (parseTransferAmount(l.amount) || 0), 0),
    [lines]
  );
  const expected = parseTransferAmount(expectedTotal);
  const totalMismatch = expectedTotal.trim() !== "" && Math.abs(expected - total) >= 0.005;

  const distinctResidentIds = useMemo(
    () => [...new Set(lines.map(l => invoiceById[l.invoiceId]?.resident_id).filter(Boolean))],
    [lines, invoiceById]
  );
  const distinctFacilityIds = useMemo(
    () => [...new Set(lines.map(l => invoiceById[l.invoiceId]?.facility_id).filter(Boolean))],
    [lines, invoiceById]
  );

  const selectedReasonLabel = useMemo(
    () => activeReasons.find(r => r.id === reasonId)?.label || "",
    [activeReasons, reasonId]
  );

  // Bank memo (DISPLAY ONLY). Single resident AND single facility → last name +
  // home number; otherwise the shared reference anchors a group memo. Uses the
  // meta variant so the form can flag when the 35-char Chase cap trimmed it.
  const bankMemoMeta = useMemo(() => {
    if (lines.length === 0) return { text: null, wasTruncated: false };
    const singleShape = distinctResidentIds.length === 1 && distinctFacilityIds.length === 1;
    if (singleShape) {
      const rid = distinctResidentIds[0];
      const fac = distinctFacilityIds[0] ? facilityMap[distinctFacilityIds[0]] : null;
      let homeNumber = null;
      if (fac) {
        if (fac.home_number != null && String(fac.home_number).trim() !== "") homeNumber = fac.home_number;
        else { const m = (fac.name || "").match(/^#(\d+)/); homeNumber = m ? m[1] : null; }
      }
      return ictBankMemoMeta({
        reasonLabel: selectedReasonLabel,
        lastName: residentById[rid]?.last_name || "",
        homeNumber,
        residentCount: 1,
      });
    }
    return ictBankMemoMeta({
      reasonLabel: selectedReasonLabel,
      lastName: "",
      groupReference: reference,
      residentCount: distinctResidentIds.length,
    });
  }, [lines.length, distinctResidentIds, distinctFacilityIds, facilityMap, selectedReasonLabel, residentById, reference]);
  const bankMemo = bankMemoMeta.text;

  const copyBankMemo = () => {
    if (!bankMemo) return;
    navigator.clipboard?.writeText(bankMemo);
    setMemoCopied(true);
    toast({ title: "Copied to clipboard" });
    setTimeout(() => setMemoCopied(false), 1500);
  };

  // A bank account must be chosen on each side; the derived llc_id follows.
  const fromAccountValid = !!fromBankAccountId;
  const toAccountValid = !!toBankAccountId;
  const allLinesValid = lines.length > 0 && lines.every(l => lineState(l).valid);

  const canSubmit =
    fromAccountValid && toAccountValid &&
    !!fromLlcId && !!toLlcId && fromLlcId !== toLlcId &&
    allLinesValid &&
    !!reasonId &&
    reference.trim() !== "";

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (fromLlcId === toLlcId) throw new Error("The sending and receiving LLC must be different.");
      if (lines.length === 0) throw new Error("Add at least one invoice.");
      if (!reasonId) throw new Error("Select a reason category.");
      if (reference.trim() === "") throw new Error("Enter a shared reference for the group.");
      for (const l of lines) {
        const st = lineState(l);
        if (!st.valid) {
          const inv = st.inv;
          throw new Error(`Invoice #${inv?.number || "—"} amount must be greater than zero and no more than its balance ($${(st.cap ?? 0).toFixed(2)}).`);
        }
      }

      // One shared group id for the whole check. A single-line group stays null
      // → lone reconcile card, exactly like a normal single transfer today.
      const gid = needsCheckGroupId({ paymentRowCount: lines.length, pniRowCount: 0 })
        ? genCheckGroupId()
        : null;

      // Create sequentially. NOT atomic — no transactional RPC yet (deliberate
      // follow-up). On a mid-group failure we STOP and report exactly which lines
      // were created vs failed so the operator can delete the partial group or
      // retry; each created transfer is independently valid and confirmable.
      const created = [];
      for (const l of lines) {
        const inv = invoiceById[l.invoiceId];
        try {
          const res = await createIntercompanyTransfer({
            fromLlcId,
            toLlcId,
            residentId: inv.resident_id,
            invoice: inv,
            amount: parseTransferAmount(l.amount),
            reference,
            reason: reasonDetails.trim(),
            reasonId,
            fromBankAccountId,
            toBankAccountId,
            checkGroupId: gid,
          });
          created.push({ number: inv.number, id: res?.ict?.id });
        } catch (err) {
          const e = new Error(
            `Group partially created. Created: ${created.map(c => `#${c.number}`).join(", ") || "none"}. `
            + `FAILED on invoice #${inv.number || "—"}: ${err?.message || "unknown error"}. `
            + `Remaining lines were NOT created. Delete the created transfers on the Intercompany Transfers page, or retry the failed lines.`
          );
          e.created = created;
          e.failedInvoice = inv.number;
          throw e;
        }
      }
      return { created, gid };
    },
    onSuccess: (res) => {
      toast({
        title: "Transfer group created",
        description: `${res.created.length} transfer${res.created.length === 1 ? "" : "s"} created${res.gid ? " (grouped)" : ""} · ${llcLabel(fromLlcId)} → ${llcLabel(toLlcId)} · ${fmtGroupAmount(total)}.`,
      });
      onCreated?.();
      onClose?.();
    },
    onError: (err) => {
      if (err?.created) {
        setPartial({ message: err.message, created: err.created, failedInvoice: err.failedInvoice });
      }
      toast({ title: "Could not create the group", description: err.message, variant: "destructive" });
    },
  });

  const groupReady = fromLlcId && toLlcId && fromLlcId !== toLlcId;

  return (
    <div className="space-y-4">
      {/* From / To BANK ACCOUNT — shared by the whole group. The account is the
          primary pick; the LLC is derived (one destination account per group). */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>From account (paid)</Label>
          <BankAccountSelect
            options={accountOptions}
            value={fromBankAccountId}
            onChange={onFromAccount}
            placeholder="Sending account..."
          />
        </div>
        <div>
          <Label>To account (owes)</Label>
          <BankAccountSelect
            options={accountOptions}
            value={toBankAccountId}
            onChange={onToAccount}
            placeholder="Receiving account..."
          />
        </div>
      </div>
      {fromLlcId && toLlcId && fromLlcId === toLlcId && (
        <p className="text-xs text-red-600 flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5" /> Sending and receiving LLC must differ.
        </p>
      )}

      {/* From → To chip summary — one check lands in one destination LLC. */}
      {groupReady && (
        <div className="flex items-center gap-2 flex-wrap rounded-md border bg-muted/40 px-3 py-2">
          <Badge variant="outline" className="font-medium">{llcLabel(fromLlcId)}</Badge>
          <ArrowLeftRight className="w-3.5 h-3.5 text-muted-foreground" />
          <Badge variant="outline" className="font-medium">{llcLabel(toLlcId)}</Badge>
          <span className="ml-auto text-xs text-muted-foreground">One check → one destination LLC</span>
        </div>
      )}

      {/* Invoice line-rows — resident + number + balance, amount, remove. */}
      {lines.length > 0 && (
        <div className="space-y-2">
          {lines.map(l => {
            const st = lineState(l);
            const inv = st.inv;
            return (
              <Card key={l.invoiceId} className="overflow-hidden">
                <CardContent className="p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium truncate">{residentName(inv?.resident_id)}</span>
                        <Badge variant="secondary" className="text-[10px] shrink-0">#{inv?.number || "—"}</Badge>
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5">
                        Balance ${Number(inv?.balance || 0).toFixed(2)}
                      </div>
                    </div>
                    <div className="w-36 shrink-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm text-muted-foreground">$</span>
                        <Input
                          type="number" step="0.01" min="0.01"
                          max={st.cap != null ? st.cap : undefined}
                          value={l.amount}
                          onChange={e => setLineAmount(l.invoiceId, e.target.value)}
                          placeholder="0.00"
                          aria-label={`Amount for invoice ${inv?.number || ""}`}
                          className={st.overCap ? "border-red-400 focus-visible:ring-red-400 h-8" : "h-8"}
                        />
                      </div>
                    </div>
                    <Button
                      type="button" variant="ghost" size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive shrink-0"
                      onClick={() => removeLine(l.invoiceId)}
                      aria-label="Remove invoice from group"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                  {st.overCap && st.cap != null && (
                    <p className="mt-1.5 text-xs text-red-600 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5" /> Can't exceed the invoice balance (${st.cap.toFixed(2)}).
                    </p>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Add-another affordance — any resident with an open/overdue invoice at To LLC. */}
      <div>
        <Select value={addPick} onValueChange={addLine} disabled={!toLlcId || invoicesFetching}>
          <SelectTrigger className="h-9 border-dashed text-indigo-600">
            <span className="flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5" />
              <SelectValue placeholder={
                !toLlcId ? "Select the receiving LLC first…"
                  : invoicesFetching ? "Loading invoices…"
                  : availableInvoices.length === 0 ? "No more open invoices at that LLC"
                  : lines.length === 0 ? "Add an invoice from this check…"
                  : "Add another invoice from this check…"
              } />
            </span>
          </SelectTrigger>
          <SelectContent>
            {availableInvoices.map(inv => (
              <SelectItem key={inv.id} value={inv.id}>
                {residentName(inv.resident_id)} · {inv.number || (inv.id || "").slice(0, 8)} · ${Number(inv.balance || 0).toFixed(2)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Running total bar — must equal the real deposit. */}
      <div className={`rounded-md border px-3 py-2.5 flex items-center justify-between gap-3 ${totalMismatch ? "border-amber-300 bg-amber-50" : "bg-muted/50"}`}>
        <div>
          <div className="text-xs text-muted-foreground">Transfer total — must equal the deposit</div>
          <div className="text-lg font-semibold">{fmtGroupAmount(total)}</div>
        </div>
        <div className="text-right text-xs text-muted-foreground">
          <div>{lines.length} line{lines.length === 1 ? "" : "s"}{distinctResidentIds.length > 0 ? ` · ${distinctResidentIds.length} resident${distinctResidentIds.length === 1 ? "" : "s"}` : ""}</div>
          {totalMismatch && (
            <div className="text-amber-700 mt-0.5">Expected {fmtGroupAmount(expected)} · off by {fmtGroupAmount(Math.abs(expected - total))} (not blocking)</div>
          )}
        </div>
      </div>

      {/* Optional expected check total */}
      <div>
        <Label className="text-xs">Expected check total (optional)</Label>
        <div className="flex items-center gap-2 mt-1 max-w-[200px]">
          <span className="text-sm text-muted-foreground">$</span>
          <Input
            type="number" step="0.01" min="0"
            value={expectedTotal}
            onChange={e => setExpectedTotal(e.target.value)}
            placeholder="0.00"
            className="h-8"
          />
        </div>
      </div>

      {/* Shared reason */}
      <div className="space-y-2">
        <div>
          <Label>Reason category * (shared by the group)</Label>
          <Select value={reasonId} onValueChange={setReasonId}>
            <SelectTrigger className="mt-1.5"><SelectValue placeholder="Select a category..." /></SelectTrigger>
            <SelectContent>
              {activeReasons.map(r => (
                <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Details (optional)</Label>
          <Input
            value={reasonDetails}
            onChange={e => setReasonDetails(e.target.value)}
            placeholder="Details (optional)"
            className="mt-1.5"
          />
        </div>
      </div>

      {/* Shared reference — the memo anchor for multi-resident groups. */}
      <div>
        <Label>Reference * (shared — the check/deposit reference)</Label>
        <Input
          value={reference}
          onChange={e => { setReference(e.target.value); setReferenceDirty(true); }}
          placeholder="Check / deposit reference"
          className="mt-1.5"
        />
        {!referenceDirty && (
          <p className="mt-1 text-xs text-muted-foreground">Suggested default — replace with the real check/deposit reference.</p>
        )}
      </div>

      {/* Bank memo — DISPLAY ONLY. Subtle accent panel with Copy. */}
      {bankMemo && (
        <div>
          <Label>Bank memo (paste into Chase)</Label>
          <div className="mt-1.5 flex items-center gap-2 rounded-md border border-l-4 border-l-indigo-500 bg-muted/40 px-3 py-2">
            <span className="flex-1 font-mono text-sm select-all break-all">{bankMemo}</span>
            <Button type="button" variant="outline" size="sm" className="h-8 shrink-0" onClick={copyBankMemo}>
              {memoCopied ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
              {memoCopied ? "Copied" : "Copy"}
            </Button>
          </div>
          {bankMemoMeta.wasTruncated ? (
            <p className="mt-1 text-xs text-amber-700 flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5" /> Trimmed to 35 characters for Chase — shorten the reference if this matters.
            </p>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">
              Write this in the Chase transfer memo so reporting can trace it.
            </p>
          )}
        </div>
      )}

      {/* Partial-failure surface — keep the dialog open so nothing is lost. */}
      {partial && (
        <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
          <p className="font-medium">Group only partially created — no remaining lines were created.</p>
          <p className="text-xs mt-0.5">{partial.message}</p>
        </div>
      )}

      <p className="text-xs text-muted-foreground bg-muted/40 border rounded px-3 py-2">
        Creates one transfer per line, all sharing a reference and group id. Each is confirmed on the
        Intercompany Transfers page; on confirm they mint payments that share the group id and collapse into one
        bank-reconciliation card.
      </p>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button
          onClick={() => saveMutation.mutate()}
          disabled={!canSubmit || saveMutation.isPending}
          className="bg-indigo-600 hover:bg-indigo-700 text-white"
        >
          {saveMutation.isPending
            ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Creating group...</>
            : `Create group (${lines.length})`}
        </Button>
      </DialogFooter>
    </div>
  );
}

export default function IntercompanyTransferDialog({ open, onOpenChange, resident, editTarget, onCreated }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isEdit = !!editTarget?.id;

  // The resident is locked either by an explicit resident prop OR by edit mode.
  const lockedResidentId = resident?.id || (isEdit ? editTarget?.resident_id : "") || "";
  const lockResident = !!lockedResidentId;

  const [fromLlcId, setFromLlcId] = useState("");
  const [toLlcId, setToLlcId] = useState("");
  // Bank account per side. When the selected LLC has exactly one active account
  // these are auto-set (no visible field); with more than one the operator picks.
  const [fromBankAccountId, setFromBankAccountId] = useState("");
  const [toBankAccountId, setToBankAccountId] = useState("");
  const [residentId, setResidentId] = useState(lockedResidentId);
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [expectedBy, setExpectedBy] = useState("");
  const [reference, setReference] = useState("");
  const [referenceDirty, setReferenceDirty] = useState(false);
  // Reason is now a structured category (reason_id) plus an optional free-text
  // details note written to the legacy `reason` column.
  const [reasonId, setReasonId] = useState("");
  const [reasonDetails, setReasonDetails] = useState("");
  // Inline "＋ Add reason" flow state.
  const [addingReason, setAddingReason] = useState(false);
  const [newReasonLabel, setNewReasonLabel] = useState("");
  const [addReasonError, setAddReasonError] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("intercompany");
  // Transient "Copied" affordance for the display-only Chase bank memo.
  const [memoCopied, setMemoCopied] = useState(false);
  // Opt-in "this check paid multiple invoices" mode — CREATE-ONLY, OFF by default.
  const [multiMode, setMultiMode] = useState(false);
  // "Cash transfer only — invoices already paid": no invoice, no payment, no hold.
  const [settlementType, setSettlementType] = useState(SETTLEMENT_APPLY);
  const isCash = settlementType === SETTLEMENT_CASH_ONLY;
  // An in_transit row can only be edited to convert it to cash-only (legacy rows
  // started with no invoice), so the choice is locked on.
  const inTransitEdit = isEdit && editTarget?.status === "in_transit";
  // An in-transit conversion may change ONLY the bank accounts and the note; every
  // other field is read-only (the service refuses a change to them as well).
  const frozen = inTransitEdit;
  // Converting a row that has an invoice detaches that invoice and releases its
  // collections hold: the person must say they understand before saving.
  const [confirmDetach, setConfirmDetach] = useState(false);

  // Tracks the invoice the edit dialog opened with, so its pre-filled amount is
  // not clobbered when the invoice query resolves (mirror of referenceDirty).
  const initialInvoiceRef = useRef(null);

  // Reset / pre-fill whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    if (isEdit) {
      setFromLlcId(editTarget.from_llc_id || "");
      setToLlcId(editTarget.to_llc_id || "");
      // Prefill stored account ids; legacy (null) rows fall through to the
      // auto/select resolution effects below, same as a fresh create.
      setFromBankAccountId(editTarget.from_bank_account_id || "");
      setToBankAccountId(editTarget.to_bank_account_id || "");
      setResidentId(editTarget.resident_id || "");
      setInvoiceId(editTarget.invoice_id || "");
      setAmount(editTarget.amount != null ? String(editTarget.amount) : "");
      setExpectedBy(editTarget.expected_by || "");
      setReference(editTarget.reference || "");
      setReferenceDirty(true); // keep the pre-filled reference when the invoice query resolves
      // Category prefills from reason_id (create-mode default is applied later,
      // once the reasons query resolves). The legacy reason text becomes details.
      setReasonId(editTarget.reason_id || "");
      setReasonDetails(editTarget.reason || "");
      setPaymentMethod(editTarget.payment_method || "intercompany");
      initialInvoiceRef.current = editTarget.invoice_id || null;
      setSettlementType(isCashOnly(editTarget) || editTarget.status === "in_transit" ? SETTLEMENT_CASH_ONLY : SETTLEMENT_APPLY);
      setConfirmDetach(false);
    } else {
      setFromLlcId("");
      setToLlcId("");
      setFromBankAccountId("");
      setToBankAccountId("");
      setResidentId(resident?.id || "");
      setInvoiceId("");
      setAmount("");
      setExpectedBy("");
      setReference("");
      setReferenceDirty(false);
      setReasonId(""); // default category applied once reasons load (see effect below)
      setReasonDetails("");
      setPaymentMethod("intercompany");
      initialInvoiceRef.current = null;
      setSettlementType(SETTLEMENT_APPLY);
      setConfirmDetach(false);
    }
    setAddingReason(false);
    setNewReasonLabel("");
    setAddReasonError("");
    setMultiMode(false); // always open in single mode
  }, [open, isEdit, editTarget, resident?.id]);

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "all"],
    queryFn: () => base44.entities.LLC.list("name", 200),
    staleTime: 60000,
    enabled: open,
  });
  const llcByCode = useMemo(() => Object.fromEntries(llcs.map(l => [l.llc_id, l])), [llcs]);
  // Only LLCs with status === 'active' gate the selector — inactive LLCs
  // (e.g. LLC-0016..0020) never appear.
  const activeLlcIdSet = useMemo(
    () => new Set(llcs.filter(l => l.status === "active").map(l => l.llc_id)),
    [llcs]
  );

  // Active bank accounts, fetched once. These are the From/To options directly:
  // an active account whose LLC is also active. A single LLC with two accounts
  // (Sacramento Senior Care, LLC-0013) shows as TWO distinct options.
  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts", "active"],
    queryFn: () => base44.entities.BankAccount.filter({ active: true }, "account_name", 500),
    staleTime: 60000,
    enabled: open,
  });
  // Accounts grouped by LLC — used to scope the EDIT selectors to the (locked)
  // stored LLC and to resolve legacy rows that predate bank_account_id.
  const accountsByLlc = useMemo(() => {
    const m = {};
    for (const a of bankAccounts) {
      if (!a.llc_id) continue;
      (m[a.llc_id] ||= []).push(a);
    }
    return m;
  }, [bankAccounts]);
  // id → llc_id, so a chosen account can derive its side's llc_id.
  const accountLlcById = useMemo(
    () => Object.fromEntries(bankAccounts.map(a => [a.id, a.llc_id])),
    [bankAccounts]
  );
  // CREATE options: every active account at an active LLC, sorted by LLC name then last_four.
  const accountOptions = useMemo(
    () => sortAccountOptions(
      bankAccounts
        .filter(a => a.llc_id && activeLlcIdSet.has(a.llc_id))
        .map(a => makeAccountOption(a, llcByCode))
    ),
    [bankAccounts, activeLlcIdSet, llcByCode]
  );
  // EDIT options: scoped to the stored LLC on each side — the LLC stays locked
  // (changing it is cancel-and-recreate) while the operator can still choose the
  // correct account within it (critical for Sacramento's two accounts). Not
  // status-gated, so an edit never breaks even if its LLC was later deactivated.
  const fromEditOptions = useMemo(
    () => sortAccountOptions((accountsByLlc[editTarget?.from_llc_id] || []).map(a => makeAccountOption(a, llcByCode))),
    [accountsByLlc, editTarget?.from_llc_id, llcByCode]
  );
  const toEditOptions = useMemo(
    () => sortAccountOptions((accountsByLlc[editTarget?.to_llc_id] || []).map(a => makeAccountOption(a, llcByCode))),
    [accountsByLlc, editTarget?.to_llc_id, llcByCode]
  );

  // Pick a bank account → set its id AND derive the side's llc_id from it.
  const onFromAccount = (id) => { setFromBankAccountId(id); setFromLlcId(accountLlcById[id] || fromLlcId); };
  const onToAccount = (id) => { setToBankAccountId(id); setToLlcId(accountLlcById[id] || toLlcId); };

  // EDIT legacy fallback — a row created before bank_account_id was stored (null)
  // still has from/to_llc_id. Resolve the account by that LLC: exactly one active
  // account → auto-select it; multiple (Sacramento) → leave empty so the operator
  // must choose. Never clobbers an already-prefilled (non-null) stored id.
  useEffect(() => {
    if (!open || !isEdit || bankAccounts.length === 0) return;
    const fa = accountsByLlc[editTarget?.from_llc_id] || [];
    if (!fromBankAccountId && fa.length === 1) setFromBankAccountId(fa[0].id);
    const ta = accountsByLlc[editTarget?.to_llc_id] || [];
    if (!toBankAccountId && ta.length === 1) setToBankAccountId(ta[0].id);
  }, [open, isEdit, bankAccounts.length, accountsByLlc, editTarget?.from_llc_id, editTarget?.to_llc_id, fromBankAccountId, toBankAccountId]);

  // Structured reason categories. Fetch ALL rows (active + inactive) once so an
  // edit that references a since-deactivated category can still display it; only
  // active rows are offered for new picks.
  const { data: reasons = [] } = useQuery({
    queryKey: ["intercompany-reasons"],
    queryFn: () => base44.entities.IntercompanyReason.list("sort_order", 200),
    staleTime: 60000,
    enabled: open,
  });

  // Residents — used both to resolve names (locked display) and, in create mode,
  // to build the alphabetical, To-LLC-scoped picker.
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "ict-picker"],
    queryFn: () => base44.entities.Resident.list("last_name", 500),
    staleTime: 60000,
    enabled: open,
  });

  // Facilities — loaded once to resolve the selected invoice's home number for the
  // display-only Chase bank memo (mirrors the facilityMap pattern in DepositMatching).
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", "ict-memo"],
    queryFn: () => base44.entities.Facility.list("name", 200),
    staleTime: 60000,
    enabled: open,
  });
  const facilityMap = useMemo(
    () => Object.fromEntries(facilities.map(f => [f.id, f])),
    [facilities]
  );

  // Open/overdue invoices at the receiving (To) LLC — the scope for both the
  // resident picker and the target-invoice picker.
  const { data: llcInvoices = [], isFetching: llcInvoicesFetching } = useQuery({
    queryKey: ["accounting-invoices", "by-llc", toLlcId, "ict"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ llc_id: toLlcId }, "-date", 500),
    staleTime: 30000,
    enabled: open && !!toLlcId,
  });

  // EDIT — authoritative fetch of the currently-linked invoice by id (read-only).
  // Guarantees the entry-cap is the invoice's CURRENT open balance the moment the
  // prefilled dialog opens, even if that invoice isn't in the To-LLC list above
  // (older than the 500-row window, or since paid/closed). The cap must never be
  // inferred from the transfer amount.
  const { data: linkedInvoiceRows = [] } = useQuery({
    queryKey: ["accounting-invoice", "by-id", editTarget?.invoice_id],
    queryFn: () => base44.entities.AccountingInvoice.filter({ id: editTarget.invoice_id }),
    staleTime: 30000,
    enabled: open && isEdit && !!editTarget?.invoice_id,
  });
  const linkedInvoice = linkedInvoiceRows[0] || null;

  // All eligible open invoices at the To-LLC (any resident).
  const llcOpenInvoices = useMemo(() => {
    return llcInvoices.filter(inv =>
      ["open", "overdue"].includes(inv.status) &&
      (inv.balance || 0) > 0 &&
      inv.invoice_type !== "credit_memo" &&
      (!toLlcId || inv.llc_id === toLlcId)
    );
  }, [llcInvoices, toLlcId]);

  // Distinct residents that have an eligible open invoice at the To-LLC.
  const eligibleResidentIds = useMemo(() => {
    const s = new Set();
    for (const inv of llcOpenInvoices) if (inv.resident_id) s.add(inv.resident_id);
    return s;
  }, [llcOpenInvoices]);

  // Resident picker options — scoped to the To-LLC, sorted last_name then first_name.
  const residentOptions = useMemo(() => {
    return residents
      .filter(r => eligibleResidentIds.has(r.id))
      .sort((a, b) => {
        const l = (a.last_name || "").localeCompare(b.last_name || "");
        return l !== 0 ? l : (a.first_name || "").localeCompare(b.first_name || "");
      });
  }, [residents, eligibleResidentIds]);

  const activeResident = useMemo(() => {
    if (resident?.id) return resident;
    return residents.find(r => r.id === residentId) || null;
  }, [resident, residents, residentId]);

  const lockedName = useMemo(() => {
    if (resident?.id) return `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || resident.id;
    if (activeResident) return `${activeResident.first_name || ""} ${activeResident.last_name || ""}`.trim() || activeResident.id;
    return lockedResidentId || "—";
  }, [resident, activeResident, lockedResidentId]);

  // Eligible target invoices — the To-LLC open invoices for the chosen resident.
  const eligibleInvoices = useMemo(() => {
    return llcOpenInvoices.filter(inv => inv.resident_id === residentId);
  }, [llcOpenInvoices, residentId]);

  // In edit mode, never silently drop the pre-filled invoice: if it isn't in the
  // eligible set, surface it anyway so the operator still sees what's set. The
  // pinned option carries the invoice's REAL balance (from the To-LLC list or the
  // by-id fetch) — NEVER the transfer amount. If neither has resolved yet, balance
  // is left null (unknown) so the cap gate blocks a save until it is known.
  const invoiceOptions = useMemo(() => {
    const opts = [...eligibleInvoices];
    if (isEdit && invoiceId && !opts.some(i => i.id === invoiceId)) {
      const pinned = llcInvoices.find(i => i.id === invoiceId) || linkedInvoice;
      opts.unshift(pinned || { id: invoiceId, number: null, balance: null });
    }
    return opts;
  }, [eligibleInvoices, isEdit, invoiceId, llcInvoices, linkedInvoice]);

  const selectedInvoice = useMemo(
    () => invoiceOptions.find(i => i.id === invoiceId) || null,
    [invoiceOptions, invoiceId]
  );

  // Create mode only: clear the chosen resident if it falls out of the To-LLC set
  // (mirror the invoice-eviction guard). Wait for the invoice query to settle so a
  // just-picked resident isn't cleared mid-load.
  useEffect(() => {
    if (isEdit || lockResident) return;
    if (!toLlcId || llcInvoicesFetching) return;
    if (residentId && !eligibleResidentIds.has(residentId)) {
      setResidentId("");
    }
  }, [isEdit, lockResident, toLlcId, llcInvoicesFetching, residentId, eligibleResidentIds]);

  // Clear the chosen invoice if it falls out of the eligible set (create mode).
  // Edit mode keeps the pre-filled invoice (see invoiceOptions).
  useEffect(() => {
    if (isEdit) return;
    if (invoiceId && !eligibleInvoices.some(i => i.id === invoiceId)) {
      setInvoiceId("");
    }
  }, [isEdit, eligibleInvoices, invoiceId]);

  // Default amount to the invoice balance; auto-suggest the reference string. In
  // edit mode, don't overwrite the pre-filled amount for the initial invoice.
  useEffect(() => {
    if (!selectedInvoice) return;
    if (!(isEdit && selectedInvoice.id === initialInvoiceRef.current)) {
      setAmount(String(selectedInvoice.balance ?? ""));
    }
    if (!referenceDirty) {
      const last = activeResident?.last_name || "";
      setReference(`ICT ${selectedInvoice.number || ""} ${last}`.trim());
    }
  }, [selectedInvoice, activeResident, referenceDirty, isEdit]);

  const llcLabel = (code) => {
    const llc = llcs.find(l => l.llc_id === code);
    return llc ? `${llc.name}${llc.llc_id ? ` (${llc.llc_id})` : ""}` : code;
  };

  const fmtPeriod = (inv) => {
    try {
      if (inv?.period_start && inv?.period_end) {
        return `${format(parseISO(inv.period_start), "MMM d")}–${format(parseISO(inv.period_end), "MMM d")}`;
      }
      if (inv?.date) return format(parseISO(inv.date), "MMM d, yyyy");
    } catch {
      /* fall through to em-dash on any unparseable date */
    }
    return "—";
  };

  const invoiceLabel = (inv) =>
    `${inv.number || (inv.id || "").slice(0, 8)} · ${fmtPeriod(inv)} · $${Number(inv.balance || 0).toFixed(2)}`;

  const parsedAmount = parseTransferAmount(amount);
  // Entry cap: a transfer can never apply more than the target invoice's CURRENT
  // open balance. The cap is derived from the selected invoice via shared pure
  // helpers (same logic the mutation backstop + unit tests use). Applies to BOTH
  // create and edit. `invoiceBalance == null` means the balance isn't known yet —
  // Save stays disabled until it resolves, so an unverifiable cap can't leak a
  // save through.
  const invoiceBalance = invoiceBalanceCap(selectedInvoice);
  const capKnown = invoiceBalance != null;
  const overCap = isTransferOverCap(amount, selectedInvoice);

  // Reason category: only active rows are offered for new picks, ordered by
  // sort_order (the query already sorts, but be explicit).
  const activeReasons = useMemo(
    () => reasons
      .filter(r => r.active)
      .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)),
    [reasons]
  );

  // If the selected category is a since-deactivated row (edit prefill), surface
  // it in the list anyway so it displays — just don't offer it for new picks.
  const referencedInactiveReason = useMemo(() => {
    if (!reasonId) return null;
    if (activeReasons.some(r => r.id === reasonId)) return null;
    return reasons.find(r => r.id === reasonId) || null;
  }, [reasonId, activeReasons, reasons]);

  // Create-mode default: select "Paid into wrong bank account" once the active
  // rows resolve and nothing is selected yet.
  useEffect(() => {
    if (!open || isEdit || reasonId) return;
    if (activeReasons.length === 0) return;
    const def = activeReasons.find(r => r.label === DEFAULT_REASON_LABEL);
    if (def) setReasonId(def.id);
  }, [open, isEdit, reasonId, activeReasons]);

  // Details are now a free-text note written straight to the `reason` column;
  // reason_id carries the category. Category is required in both modes.
  const reason = reasonDetails.trim();
  const reasonValid = !!reasonId;

  // ── Chase bank memo (DISPLAY ONLY) ──────────────────────────────────────────
  // A ready-to-paste memo derived live from the selected reason + resident +
  // home number. Never persisted, never sent to create/confirm — a copy aid so
  // reporting can trace the Chase transfer. Recomputes as reason/resident/invoice
  // change. Home number: prefer Facility.home_number, else the "#NN" name prefix.
  const selectedReasonLabel = useMemo(
    () => reasons.find(r => r.id === reasonId)?.label || "",
    [reasons, reasonId]
  );
  const homeNumber = useMemo(() => {
    const fac = selectedInvoice?.facility_id ? facilityMap[selectedInvoice.facility_id] : null;
    if (!fac) return null;
    if (fac.home_number != null && String(fac.home_number).trim() !== "") return fac.home_number;
    const m = (fac.name || "").match(/^#(\d+)/);
    return m ? m[1] : null;
  }, [selectedInvoice, facilityMap]);
  const bankMemo = useMemo(
    () => ictBankMemo({
      reasonLabel: selectedReasonLabel,
      lastName: activeResident?.last_name || "",
      homeNumber,
    }),
    [selectedReasonLabel, activeResident, homeNumber]
  );
  const copyBankMemo = () => {
    if (!bankMemo) return;
    navigator.clipboard?.writeText(bankMemo);
    setMemoCopied(true);
    toast({ title: "Copied to clipboard" });
    setTimeout(() => setMemoCopied(false), 1500);
  };

  // A bank account must be chosen on each side (the derived llc_id follows it).
  const fromAccountValid = !!fromBankAccountId;
  const toAccountValid = !!toBankAccountId;

  // Cash transfer only: no resident / invoice / cap. Both bank accounts, a note and
  // an amount are required (the same rules the service and the DB CHECK enforce).
  const cashProblems = cashOnlyProblems({
    toLlcId, fromLlcId, fromBankAccountId, toBankAccountId, note: reason, amount: parsedAmount,
  });

  // Detaching an invoice (converting a row that has one) needs an explicit tick.
  const detachesInvoice = isEdit && isCash && !!editTarget?.invoice_id && !isCashOnly(editTarget);
  const detachInvoiceLabel = linkedInvoice?.number
    ? `#${linkedInvoice.number}`
    : (editTarget?.invoice_id ? `(id ${String(editTarget.invoice_id).slice(0, 8)}…)` : "");

  const canSubmit = isCash
    // An in-transit conversion keeps the stored category and expected date (they are
    // frozen and a legacy row may lack them), so only a pending/new row needs them.
    ? cashProblems.length === 0 && !addingReason
      && (frozen || (reasonValid && !!expectedBy))
      && (!detachesInvoice || confirmDetach)
    : (
      !!toLlcId &&
      !!residentId &&
      !!selectedInvoice &&
      capKnown &&
      parsedAmount > 0 &&
      !overCap &&
      reasonValid &&
      fromAccountValid &&
      toAccountValid &&
      !addingReason &&
      !!expectedBy &&
      fromLlcId !== toLlcId
    );

  // Inline creation of a new category (＋ Add reason). New rows are active and
  // sort after all existing ones. A UNIQUE(label) collision surfaces inline.
  const addReasonMutation = useMutation({
    mutationFn: async () => {
      const label = newReasonLabel.trim();
      if (!label) throw new Error("Enter a name for the reason.");
      const maxSort = reasons.reduce((m, r) => Math.max(m, Number(r.sort_order) || 0), 0);
      return base44.entities.IntercompanyReason.create({
        label,
        active: true,
        sort_order: maxSort + 10,
      });
    },
    onSuccess: (row) => {
      // Make the new row visible immediately so its SelectItem exists, then
      // refetch for canonical ordering.
      qc.setQueryData(["intercompany-reasons"], (old = []) =>
        old.some(r => r.id === row.id) ? old : [...old, row]
      );
      qc.invalidateQueries({ queryKey: ["intercompany-reasons"] });
      setReasonId(row.id);
      setAddingReason(false);
      setNewReasonLabel("");
      setAddReasonError("");
    },
    onError: (err) => {
      const msg = /duplicate|unique|already exists/i.test(err?.message || "")
        ? "A reason with that name already exists."
        : (err?.message || "Could not add the reason.");
      setAddReasonError(msg);
    },
  });

  const onCategoryChange = (val) => {
    if (val === ADD_REASON_VALUE) {
      setAddingReason(true);
      setNewReasonLabel("");
      setAddReasonError("");
      return;
    }
    setReasonId(val);
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (fromLlcId && fromLlcId === toLlcId) {
        throw new Error("The sending and receiving LLC must be different.");
      }
      if (parsedAmount <= 0) {
        throw new Error("Amount must be greater than zero.");
      }
      if (isCash) {
        if (cashProblems.length) throw new Error(cashProblems.join(" "));
      } else {
        if (!capKnown) {
          throw new Error("The invoice balance isn't loaded yet — wait a moment and try again.");
        }
        if (overCap) {
          throw new Error(`Amount can't exceed the invoice balance ($${invoiceBalance.toFixed(2)}).`);
        }
      }
      if (!reasonValid && !frozen) {
        throw new Error("Select a reason category.");
      }
      if (detachesInvoice && !confirmDetach) {
        throw new Error(`Confirm that invoice ${detachInvoiceLabel} will be detached and its collections hold released.`);
      }
      if (isEdit) {
        return updateIntercompanyTransfer({
          ict: editTarget,
          fromLlcId,
          toLlcId,
          invoice: isCash ? null : selectedInvoice,
          amount: parsedAmount,
          expectedBy,
          reference,
          reason,
          reasonId,
          fromBankAccountId,
          toBankAccountId,
          paymentMethod,
          // Sent only for cash-only; an ordinary edit carries no settlement key.
          settlementType: isCash ? SETTLEMENT_CASH_ONLY : undefined,
          // The stored resident, so the service can refuse a change on an in-transit
          // conversion (this dialog never changes it).
          residentId: editTarget?.resident_id || null,
        });
      }
      return createIntercompanyTransfer({
        fromLlcId,
        toLlcId,
        residentId: isCash && !lockResident ? "" : residentId,
        invoice: isCash ? null : selectedInvoice,
        amount: parsedAmount,
        expectedBy,
        reference,
        reason,
        reasonId,
        fromBankAccountId,
        toBankAccountId,
        settlementType: isCash ? SETTLEMENT_CASH_ONLY : undefined,
      });
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["intercompany-transfers"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      if (isEdit) {
        toast({
          title: res?.noop ? "No change" : "Intercompany transfer updated",
          description: res?.noop
            ? "This transfer was no longer pending — nothing was changed."
            : (isCash
              ? `${llcLabel(fromLlcId) || "?"} → ${llcLabel(toLlcId)} · $${parsedAmount.toFixed(2)} · cash transfer only (no invoice).`
              : `${llcLabel(fromLlcId) || "?"} → ${llcLabel(toLlcId)} · $${parsedAmount.toFixed(2)} · invoice #${selectedInvoice?.number || "—"}.`),
        });
      } else {
        toast({
          title: "Intercompany transfer created",
          description: isCash
            ? `${llcLabel(fromLlcId) || "?"} → ${llcLabel(toLlcId)} · $${parsedAmount.toFixed(2)} · cash transfer only: no invoice, no payment, no collections hold.`
            : `${llcLabel(fromLlcId) || "?"} → ${llcLabel(toLlcId)} · $${parsedAmount.toFixed(2)} · invoice #${selectedInvoice?.number} held from collections until ${expectedBy}.`,
        });
        onCreated?.();
      }
      onOpenChange(false);
    },
    onError: (err) => toast({
      title: isEdit ? "Could not update transfer" : "Could not create transfer",
      description: err.message,
      variant: "destructive",
    }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-indigo-600" />
            {isEdit ? "Edit Intercompany Transfer" : (multiMode ? "New Intercompany Transfer — Multiple Invoices" : "New Intercompany Transfer")}
          </DialogTitle>
        </DialogHeader>

        {/* Opt-in multi-invoice toggle — CREATE-ONLY. OFF renders the single path
            below, byte-unchanged; ON swaps in the grouped MultiInvoiceTransferForm. */}
        {!isEdit && !isCash && (
          <label className="flex items-center gap-2 rounded-md border bg-slate-50 px-3 py-2 text-sm cursor-pointer">
            <input type="checkbox" checked={multiMode} onChange={e => setMultiMode(e.target.checked)} />
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-indigo-600" />
              This check paid multiple invoices
            </span>
          </label>
        )}

        {/* Cash transfer only — single form only (never combined with the grouped
            multi-invoice form). Locked on when converting an in-transit row. */}
        {!multiMode && (
          <label className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${inTransitEdit ? "bg-amber-50 border-amber-200" : "bg-slate-50 cursor-pointer"}`}>
            <input
              type="checkbox"
              className="mt-0.5"
              checked={isCash}
              disabled={inTransitEdit}
              onChange={e => {
                const on = e.target.checked;
                setSettlementType(on ? SETTLEMENT_CASH_ONLY : SETTLEMENT_APPLY);
                if (on) {
                  // No invoice in this mode; drop any resident/invoice picked for
                  // the apply path (a locked resident stays).
                  setInvoiceId("");
                  if (!lockResident) setResidentId("");
                }
              }}
            />
            <span>
              <span className="font-medium">Cash transfer only — invoices already paid</span>
              <span className="block text-xs text-muted-foreground mt-0.5">
                {inTransitEdit
                  ? "This transfer is already in transit, so it can only be converted to a cash transfer only. Only the bank accounts and the note can change; the amount, LLCs, resident, dates, reference and category are locked."
                  : "Records the money moved between the two bank accounts. No invoice is chosen, no payment is posted and no collections hold is placed."}
              </span>
            </span>
          </label>
        )}

        {!isEdit && multiMode ? (
          <MultiInvoiceTransferForm
            llcs={llcs}
            accountOptions={accountOptions}
            accountLlcById={accountLlcById}
            activeReasons={activeReasons}
            residents={residents}
            facilityMap={facilityMap}
            onCreated={onCreated}
            onClose={() => onOpenChange(false)}
          />
        ) : (
          <>
        <div className="space-y-4">
          {/* From / To BANK ACCOUNT. On edit the options are scoped to the stored
              LLC on each side, so the LLC stays locked (changing it is cancel-and-
              recreate) while the account within it can still be corrected. */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>From account (paid)</Label>
              <BankAccountSelect
                options={isEdit ? fromEditOptions : accountOptions}
                value={fromBankAccountId}
                onChange={onFromAccount}
                placeholder={isEdit ? "Select account..." : "Sending account..."}
              />
            </div>
            <div>
              <Label>To account (owes)</Label>
              <BankAccountSelect
                options={isEdit ? toEditOptions : accountOptions}
                value={toBankAccountId}
                onChange={onToAccount}
                placeholder={isEdit ? "Select account..." : "Receiving account..."}
              />
            </div>
          </div>
          {fromLlcId && toLlcId && fromLlcId === toLlcId && (
            <p className="text-xs text-red-600 flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5" /> Sending and receiving accounts must be at different LLCs.
            </p>
          )}

          {/* Resident — not used by a cash transfer only (unless one is locked in) */}
          {(!isCash || lockResident) && (
          <div>
            <Label>Resident</Label>
            {lockResident ? (
              <div className="mt-1.5 px-3 py-2 rounded-md border bg-muted/40 text-sm font-medium">
                {lockedName}
              </div>
            ) : (
              <Select value={residentId} onValueChange={setResidentId} disabled={!toLlcId}>
                <SelectTrigger className="mt-1.5">
                  <SelectValue placeholder={
                    !toLlcId ? "Select To LLC first"
                      : residentOptions.length === 0 ? "No residents with open invoices at that LLC"
                      : "Select resident..."
                  } />
                </SelectTrigger>
                <SelectContent>
                  {residentOptions.map(r => (
                    <SelectItem key={r.id} value={r.id}>
                      {`${r.first_name || ""} ${r.last_name || ""}`.trim() || r.id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          )}

          {/* Target invoice — not used by a cash transfer only */}
          {!isCash && (
          <div>
            <Label>Target Invoice {toLlcId ? "(open/overdue at receiving LLC)" : ""}</Label>
            <Select value={invoiceId} onValueChange={setInvoiceId} disabled={!residentId || !toLlcId}>
              <SelectTrigger className="mt-1.5">
                <SelectValue placeholder={
                  !toLlcId ? "Select the receiving LLC first..."
                    : !residentId ? "Select a resident first..."
                    : invoiceOptions.length === 0 ? "No open invoices at that LLC"
                    : "Select invoice..."
                } />
              </SelectTrigger>
              <SelectContent>
                {invoiceOptions.map(inv => (
                  <SelectItem key={inv.id} value={inv.id}>
                    {invoiceLabel(inv)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedInvoice && (
              <div className="mt-1.5 text-xs text-muted-foreground flex items-center gap-2">
                <Badge variant="outline" className="bg-orange-50 text-orange-700 border-orange-200">
                  ${(selectedInvoice.balance || 0).toFixed(2)} balance
                </Badge>
                {selectedInvoice.date && <span>Issued {fmtPeriod({ date: selectedInvoice.date })}</span>}
              </div>
            )}
          </div>
          )}

          {/* Amount + Expected-by */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Amount *</Label>
              <div className="flex items-center gap-2 mt-1.5">
                <span className="text-sm text-muted-foreground">$</span>
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={!isCash && capKnown ? invoiceBalance : undefined}
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  disabled={frozen}
                  placeholder="0.00"
                  className={!isCash && overCap ? "border-red-400 focus-visible:ring-red-400" : ""}
                />
              </div>
              {!isCash && selectedInvoice && (
                !capKnown ? (
                  <p className="mt-1 text-xs text-muted-foreground">Loading invoice balance…</p>
                ) : overCap ? (
                  <p className="mt-1 text-xs text-red-600 flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5" />
                    Amount can't exceed the invoice balance (${invoiceBalance.toFixed(2)}).
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">Max: ${invoiceBalance.toFixed(2)}</p>
                )
              )}
            </div>
            <div>
              <Label>Expected By *</Label>
              <Input type="date" value={expectedBy} onChange={e => setExpectedBy(e.target.value)} disabled={frozen} className="mt-1.5" />
            </div>
          </div>

          {/* Payment method — editable on edit; create hard-codes "intercompany". */}
          {isEdit && (
            <div>
              <Label>Payment Method</Label>
              <Input
                value={paymentMethod}
                onChange={e => setPaymentMethod(e.target.value)}
                disabled={frozen}
                placeholder="intercompany"
                className="mt-1.5"
              />
            </div>
          )}

          {/* Reference */}
          <div>
            <Label>Reference</Label>
            <Input
              value={reference}
              onChange={e => { setReference(e.target.value); setReferenceDirty(true); }}
              disabled={frozen}
              placeholder="ICT INV-… LastName"
              className="mt-1.5"
            />
          </div>

          {/* Bank memo — DISPLAY ONLY. Derived live from reason + resident + home
              number; never persisted and never affects create/confirm. Shown only
              when the selected reason maps to a memo prefix. */}
          {bankMemo && (
            <div>
              <Label>Bank memo (paste into Chase)</Label>
              <div className="mt-1.5 flex items-center gap-2">
                <div className="flex-1 font-mono text-sm px-3 py-2 rounded-md border bg-muted/40 select-all break-all">
                  {bankMemo}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 shrink-0"
                  onClick={copyBankMemo}
                >
                  {memoCopied ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
                  {memoCopied ? "Copied" : "Copy"}
                </Button>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Write this in the Chase transfer memo so reporting can trace it.
              </p>
            </div>
          )}

          {/* Reason — a structured category (writes reason_id) plus an optional
              free-text details note (writes the legacy `reason` column). */}
          <div className="space-y-2">
            <div>
              <Label>Reason category *</Label>
              <Select value={reasonId} onValueChange={onCategoryChange} disabled={frozen}>
                <SelectTrigger className="mt-1.5"><SelectValue placeholder="Select a category..." /></SelectTrigger>
                <SelectContent>
                  {referencedInactiveReason && (
                    <SelectItem value={referencedInactiveReason.id}>
                      {referencedInactiveReason.label} (inactive)
                    </SelectItem>
                  )}
                  {activeReasons.map(r => (
                    <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>
                  ))}
                  <SelectItem value={ADD_REASON_VALUE}>
                    <span className="flex items-center gap-1.5 text-indigo-600">
                      <Plus className="w-3.5 h-3.5" /> Add reason
                    </span>
                  </SelectItem>
                </SelectContent>
              </Select>
              {addingReason && (
                <div className="mt-2 flex items-center gap-2">
                  <Input
                    autoFocus
                    value={newReasonLabel}
                    onChange={e => { setNewReasonLabel(e.target.value); setAddReasonError(""); }}
                    onKeyDown={e => {
                      if (e.key === "Enter") { e.preventDefault(); if (!addReasonMutation.isPending) addReasonMutation.mutate(); }
                      if (e.key === "Escape") { setAddingReason(false); setNewReasonLabel(""); setAddReasonError(""); }
                    }}
                    placeholder="New reason name…"
                    className="h-9"
                  />
                  <Button
                    type="button"
                    size="sm"
                    className="bg-indigo-600 hover:bg-indigo-700 text-white"
                    disabled={!newReasonLabel.trim() || addReasonMutation.isPending}
                    onClick={() => addReasonMutation.mutate()}
                  >
                    {addReasonMutation.isPending
                      ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      : <Check className="w-3.5 h-3.5" />}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={addReasonMutation.isPending}
                    onClick={() => { setAddingReason(false); setNewReasonLabel(""); setAddReasonError(""); }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </Button>
                </div>
              )}
              {addReasonError && (
                <p className="mt-1 text-xs text-red-600 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5" /> {addReasonError}
                </p>
              )}
            </div>
            <div>
              <Label>{isCash ? "Note * (which invoices this settled, and why none is applied)" : "Details (optional)"}</Label>
              <Input
                value={reasonDetails}
                onChange={e => setReasonDetails(e.target.value)}
                placeholder={isCash ? "Note (required)" : "Details (optional)"}
                className="mt-1.5"
              />
            </div>
          </div>

          {detachesInvoice && (
            <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
              <p className="font-medium flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5" /> This transfer is linked to invoice {detachInvoiceLabel}.
              </p>
              <p className="text-xs mt-1">
                Saving will <strong>detach invoice {detachInvoiceLabel}</strong> from this transfer and <strong>release its collections hold</strong>,
                so the invoice goes back into collections. No payment is posted either way.
              </p>
              <label className="mt-2 flex items-start gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={confirmDetach}
                  onChange={e => setConfirmDetach(e.target.checked)}
                />
                <span>I understand: detach invoice {detachInvoiceLabel} and release its collections hold.</span>
              </label>
            </div>
          )}

          {isCash ? (
            <p className="text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
              Cash transfer only: <strong>no invoice is touched, no payment is posted and no collections hold is placed.</strong>{" "}
              Both bank accounts and a note are required. <strong>Confirm</strong> on the Intercompany Transfers page just closes it and records who did.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
              {isEdit ? "Saving" : "Creating"} this transfer holds invoice #{selectedInvoice?.number || "—"} out of collections until <strong>{expectedBy || "the expected date"}</strong>.
              No payment is posted until you <strong>Confirm</strong> the transfer on the Intercompany Transfers page.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={!canSubmit || saveMutation.isPending}
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
          >
            {saveMutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />{isEdit ? "Saving..." : "Creating..."}</>
              : (isEdit ? "Save Changes" : "Create Transfer")}
          </Button>
        </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
