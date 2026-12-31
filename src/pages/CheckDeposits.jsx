import React, { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { AlertTriangle, Camera, CheckCircle2, ImagePlus, Landmark, Loader2, RefreshCw, X } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import SignedImage from "@/components/ui/SignedImage";
import StorageLink from "@/components/ui/StorageLink";
import { toast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { imagesFromClipboard } from "@/lib/clipboardImages";
import {
  TABS, STATUS_LABEL, CHECK_DEPOSIT_RECEIPT_BUCKET, money, cleanLast4, parseAmount, amountsMatch, depositFlags,
  countsByTab, itemsForTab, approvableMatchedIds, checkWho, companyNames, accountLabel, explainDepositError,
  transferByDeposit, transferIsOpen, transferLine, problemOutcome, photoFlags, prefillFromRead, readSummary, attachReads,
} from "@/lib/checkDeposits";
import {
  fetchCheckDeposits, fetchCheckDepositTransfers, uploadReceipt, recordDeposit, auditDeposits, removeDeposit,
  readReceiptPhoto, fetchReceiptReads,
} from "@/lib/checkDepositsApi";

// ── Check Deposits (/check-deposits) ────────────────────────────────────────────────────────────────────────────────
// Every check posted as a payment lands here by itself (trigger on accounting_payment, one item per physical check).
//   To deposit — the office manager mobile-deposits it and saves a photo of the bank's confirmation screen plus the
//                account's last 4, the amount and the confirmation number. That closes her task.
//                AI reads the photo as soon as it is added and fills the empty boxes (read-deposit-receipt); she checks them.
//   To audit   — someone else compares it with the check. The CRM flags a wrong account or amount by itself, and a photo
//                that the AI read differently from what was typed; matched
//                ones can be approved together, a flagged one needs a note or goes to Problems.
//   Problems   — stay until resolved with a note or a new receipt is recorded. A check that went into ANOTHER company's
//                account drafts the intercompany transfer that moves it (and a send task); confirming that transfer
//                resolves the check by itself, and Resolve is hidden while the transfer is still open.
// ACCESS: Layout refuses roles outside canUseCheckDeposits(); every RPC re-checks public.can_use_check_deposits().

const fmtDate = (d) => {
  if (!d) return "";
  try { return format(parseISO(String(d)), "MMM d, yyyy"); } catch { return String(d); }
};
const fmtWhen = (d) => {
  if (!d) return "";
  try { return format(new Date(d), "MMM d, h:mm a"); } catch { return String(d); }
};

function Flags({ item }) {
  const flags = depositFlags(item);
  if (!item.receipt_last4) return null;
  if (flags.length === 0) {
    return (
      <p className="flex items-center gap-1.5 text-sm font-medium text-emerald-700">
        <CheckCircle2 className="w-4 h-4" /> Matches the check: right account and amount.
      </p>
    );
  }
  return (
    <ul className="space-y-1">
      {flags.map((f) => (
        <li key={f.key} className="flex items-start gap-1.5 text-sm font-medium text-red-700">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {f.text}
        </li>
      ))}
    </ul>
  );
}

function CheckFacts({ item }) {
  return (
    <div className="space-y-2 text-sm">
      <div className="rounded-md bg-muted/50 p-3">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">Deposit to</p>
        <p className="font-semibold">{companyNames(item)}</p>
        {(item.expected_accounts || []).length === 0 ? (
          <p className="text-red-700">No bank account on file for this company.</p>
        ) : (
          (item.expected_accounts || []).map((a, i) => (
            <p key={i} className="text-base font-semibold text-primary">{accountLabel(a)}{a.account_name ? ` · ${a.account_name}` : ""}</p>
          ))
        )}
        <p className="mt-1">
          Check amount <span className="font-semibold">{money(item.expected_amount)}</span>
          {Number(item.pni_amount) > 0 && <span className="text-muted-foreground"> (includes {money(item.pni_amount)} PNI)</span>}
        </p>
      </div>
      <ul className="space-y-0.5">
        {(item.payments || []).map((p) => (
          <li key={p.payment_id} className={p.voided ? "line-through text-muted-foreground" : ""}>
            {p.resident || "No resident"}{p.payer ? ` · ${p.payer}` : ""}{p.invoice_number ? ` · ${p.invoice_number}` : " · on account"}
            {" · "}{money(p.amount)}{p.voided ? " (voided)" : ""}
          </li>
        ))}
        {(item.pni_rows || []).map((r) => (
          <li key={r.pni_transaction_id} className={r.voided ? "line-through text-muted-foreground" : ""}>
            {r.resident || "No resident"}{r.source ? ` · ${r.source}` : ""}{" · PNI · "}{money(r.amount)}{r.voided ? " (voided)" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Photos({ item }) {
  const checks = item.check_images || [];
  return (
    <div className="grid grid-cols-2 gap-2">
      <div>
        <p className="text-xs text-muted-foreground mb-1">Check</p>
        {checks.length === 0 ? (
          <p className="text-xs text-muted-foreground">No check photo was attached when it was posted.</p>
        ) : (
          checks.map((u, i) => (
            <StorageLink key={i} value={u}>
              <SignedImage src={u} alt={`Check photo ${i + 1}`} className="w-full max-h-56 object-contain rounded border bg-white" />
            </StorageLink>
          ))
        )}
      </div>
      <div>
        <p className="text-xs text-muted-foreground mb-1">Bank receipt</p>
        {item.receipt_path ? (
          <StorageLink value={item.receipt_path} bucket={CHECK_DEPOSIT_RECEIPT_BUCKET}>
            <SignedImage src={item.receipt_path} bucket={CHECK_DEPOSIT_RECEIPT_BUCKET} alt="Deposit receipt"
              className="w-full max-h-56 object-contain rounded border bg-white" />
          </StorageLink>
        ) : (
          <p className="text-xs text-muted-foreground">Not deposited yet.</p>
        )}
      </div>
    </div>
  );
}

function ReceiptFacts({ item, names }) {
  if (!item.receipt_last4) return null;
  return (
    <div className="text-sm space-y-0.5">
      <p>
        Receipt: account <span className="font-semibold">...{item.receipt_last4}</span>, amount{" "}
        <span className="font-semibold">{money(item.receipt_amount)}</span>
        {item.confirmation_number ? <> , confirmation <span className="font-mono">{item.confirmation_number}</span></> : null}
      </p>
      {item.ai_read && (
        <p className="text-muted-foreground">
          AI read of the photo{item.ai_read.confidence === "low" ? " (not clear)" : ""}:{" "}
          {[item.ai_read.last4 ? `account ...${item.ai_read.last4}` : null,
            item.ai_read.amount != null ? money(item.ai_read.amount) : null,
            item.ai_read.date ? fmtDate(item.ai_read.date) : null,
            item.ai_read.confirmation ? `confirmation ${item.ai_read.confirmation}` : null].filter(Boolean).join(", ") || "nothing readable"}
          {item.ai_read.date && item.deposit_date && item.ai_read.date !== item.deposit_date && item.ai_read.confidence !== "low"
            ? ` (deposit date typed: ${fmtDate(item.deposit_date)})` : ""}
        </p>
      )}
      <p className="text-muted-foreground">
        Deposited {fmtDate(item.deposit_date)} by {names[item.deposited_by] || "someone"}
        {item.deposit_note ? ` · "${item.deposit_note}"` : ""}
      </p>
      {item.audit_note && (
        <p className="text-muted-foreground">Audit note ({names[item.audited_by] || "someone"}): {item.audit_note}</p>
      )}
      {item.removed_reason && <p className="text-muted-foreground">Taken out: {item.removed_reason}</p>}
    </div>
  );
}

function DepositForm({ item, onDone }) {
  const fileRef = useRef(null);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [last4, setLast4] = useState("");
  const [amount, setAmount] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [depositDate, setDepositDate] = useState(todayLA());
  const [dateTouched, setDateTouched] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The photo is uploaded as soon as it is picked so the AI can read it; Save reuses that upload.
  const [uploaded, setUploaded] = useState(null); // { file, path }
  const [reading, setReading] = useState(false);
  const [read, setRead] = useState(null);
  const pickSeq = useRef(0);
  const live = useRef({});
  live.current = { last4, amount, confirmation, depositDate, dateTouched };

  const l4 = cleanLast4(last4);
  const amt = parseAmount(amount);
  const expected = item.expected_last4 || [];
  const warnAccount = l4.length === 4 && expected.length > 0 && !expected.includes(l4);
  const warnAmount = amt != null && !amountsMatch(amt, item.expected_amount);
  const ready = file && l4.length === 4 && amt != null && !busy && !reading;
  const typedVsPhoto = photoFlags(read, { last4: l4.length === 4 ? l4 : null, amount: amt, confirmation: confirmation.trim() || null });

  const readPhoto = async (f) => {
    const seq = ++pickSeq.current;
    setRead(null);
    setReading(true);
    try {
      const path = await uploadReceipt(item.id, f);
      if (seq !== pickSeq.current) return;
      setUploaded({ file: f, path });
      const r = await readReceiptPhoto(item.id, path);
      if (seq !== pickSeq.current || !r) return;
      setRead(r);
      // Read the boxes as they are NOW (she may have typed while the photo was being read); fill only empty ones.
      const cur = live.current;
      const next = prefillFromRead(r, { ...cur, depositDateUntouched: !cur.dateTouched }, todayLA());
      if (next.last4 !== cur.last4) setLast4((v) => (String(v).trim() ? v : next.last4));
      if (next.amount !== cur.amount) setAmount((v) => (String(v).trim() ? v : next.amount));
      if (next.confirmation !== cur.confirmation) setConfirmation((v) => (String(v).trim() ? v : next.confirmation));
      if (next.depositDate !== cur.depositDate && !cur.dateTouched) setDepositDate(next.depositDate);
    } catch {
      // Upload or read failed: nothing is lost, Save uploads the photo and she types the values by hand.
    } finally {
      if (seq === pickSeq.current) setReading(false);
    }
  };

  const accept = (f) => {
    if (!f) return;
    setFile(f);
    setPreview(URL.createObjectURL(f));
    setError("");
    readPhoto(f);
  };

  const pick = (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    accept(f);
  };

  // Ctrl+V of a screenshot takes the same path as a picked photo (upload, then the AI read).
  const onPaste = (e) => {
    const images = imagesFromClipboard(e.clipboardData);
    if (!images.length) return;
    e.preventDefault();
    accept(images[0]);
  };

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const path = uploaded?.file === file ? uploaded.path : await uploadReceipt(item.id, file);
      const res = await recordDeposit({ id: item.id, receiptPath: path, last4: l4, amount: amt, confirmation, depositDate, note });
      toast({
        title: res?.account_match && res?.amount_match ? "Deposit saved. It matches the check." : "Deposit saved, but it does not match the check.",
        description: res?.account_match && res?.amount_match ? "It now waits for audit." : "It is flagged for the audit.",
        variant: res?.account_match && res?.amount_match ? "default" : "destructive",
      });
      onDone();
    } catch (err) {
      setError(explainDepositError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 border-t pt-3" onPaste={onPaste}>
      <p className="text-sm font-medium">After the mobile deposit, add the bank&apos;s confirmation screen:</p>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={pick} />
      {preview ? (
        <div className="relative">
          <img src={preview} alt="Receipt to upload" className="w-full max-h-64 object-contain rounded border bg-white" />
          <Button type="button" size="sm" variant="secondary" className="absolute top-2 right-2" onClick={() => fileRef.current?.click()}>
            Change photo
          </Button>
        </div>
      ) : (
        <Button type="button" variant="outline" className="w-full h-14 text-base" onClick={() => fileRef.current?.click()}>
          <Camera className="w-5 h-5 mr-2" /> Photo or screenshot of the receipt
        </Button>
      )}
      <div
        role="button"
        tabIndex={0}
        aria-label="Paste screenshot here"
        className="flex min-h-[44px] items-center gap-2 rounded-md border-2 border-dashed border-muted-foreground/30 px-3 py-2 text-sm text-muted-foreground outline-none focus:border-primary focus:bg-primary/5"
      >
        <ImagePlus className="w-4 h-4" /> Paste: click here, then press Ctrl+V to paste a screenshot
      </div>
      {reading && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" /> Reading the photo…
        </p>
      )}
      {!reading && read && <p className="text-sm text-muted-foreground">{readSummary(read)}</p>}
      <div className="grid grid-cols-2 gap-2">
        <label className="text-sm">
          Account last 4 on receipt
          <Input inputMode="numeric" maxLength={8} value={last4} onChange={(e) => setLast4(e.target.value)} placeholder="3746" className="h-11 text-base" />
        </label>
        <label className="text-sm">
          Amount on receipt
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(item.expected_amount ?? "")} className="h-11 text-base" />
        </label>
        <label className="text-sm">
          Confirmation number
          <Input inputMode="numeric" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} className="h-11 text-base" />
        </label>
        <label className="text-sm">
          Deposit date
          <Input type="date" value={depositDate} max={todayLA()} onChange={(e) => { setDepositDate(e.target.value); setDateTouched(true); }} className="h-11 text-base" />
        </label>
      </div>
      {warnAccount && (
        <p className="text-sm font-medium text-red-700">
          ...{l4} is not {companyNames(item)}&apos;s account (...{expected.join(" or ...")}). If that is what the receipt says, save it anyway so it is flagged.
        </p>
      )}
      {warnAmount && (
        <p className="text-sm font-medium text-red-700">The check is {money(item.expected_amount)}. If the receipt says otherwise, save it anyway so it is flagged.</p>
      )}
      {typedVsPhoto.map((f) => (
        <p key={f.key} className="text-sm font-medium text-amber-700">
          {f.text} Fix the box if the photo is right; if you are sure, save it and the audit will see the difference.
        </p>
      ))}
      <Textarea rows={2} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      {error && <p className="text-sm text-red-700">{error}</p>}
      <Button className="w-full h-12 text-base" disabled={!ready} onClick={save}>
        {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null} Save deposit
      </Button>
    </div>
  );
}

function NoteAction({ label, placeholder, variant = "outline", onSubmit }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) return <Button variant={variant} onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <div className="w-full space-y-2">
      <Textarea rows={2} placeholder={placeholder} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
      <div className="flex gap-2">
        <Button variant={variant} disabled={!note.trim() || busy}
          onClick={async () => { setBusy(true); try { await onSubmit(note.trim()); setOpen(false); setNote(""); } catch { /* the toast already said why */ } finally { setBusy(false); } }}>
          {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}{label}
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}><X className="w-4 h-4" /></Button>
      </div>
    </div>
  );
}

function TransferNote({ transfer }) {
  if (!transfer) return null;
  const open = transferIsOpen(transfer);
  return (
    <div className={`text-sm rounded border p-2 ${open ? "border-amber-300 bg-amber-50" : "bg-muted/40"}`}>
      <p>{transferLine(transfer)}</p>
      {open && (
        <p className="text-muted-foreground">
          This check resolves by itself when the transfer is confirmed.{" "}
          <a href="/intercompany-transfers" className="underline">Open Intercompany Transfers</a>
        </p>
      )}
    </div>
  );
}

function DepositCard({ item, me, names, openId, onChanged, transfer }) {
  const [open, setOpen] = useState(item.id === openId);
  const flags = depositFlags(item);
  const mine = item.deposited_by && item.deposited_by === me;

  const act = async (fn, okText) => {
    try {
      const res = await fn();
      toast(typeof okText === "function" ? okText(res) : { title: okText });
      onChanged();
    } catch (err) {
      toast({ title: "Not saved", description: explainDepositError(err), variant: "destructive" });
      throw err;
    }
  };

  return (
    <div id={`deposit-${item.id}`} className={`rounded-lg border bg-card p-3 sm:p-4 ${flags.length ? "border-red-300" : ""}`}>
      <button type="button" className="w-full text-left" onClick={() => setOpen((v) => !v)}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold">
              {item.check_number ? `Check #${item.check_number}` : "Check"} · {money(item.expected_amount)}
            </p>
            <p className="text-sm text-muted-foreground truncate">{checkWho(item)}</p>
            <p className="text-sm">
              <Landmark className="inline w-3.5 h-3.5 mr-1" />{companyNames(item)}
              {(item.expected_accounts || []).length > 0 && ` · ${(item.expected_accounts || []).map(accountLabel).join(" or ")}`}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <Badge variant="outline">{STATUS_LABEL[item.status] || item.status}</Badge>
            {flags.length > 0 && <Badge className="border-0 bg-red-100 text-red-700">Mismatch</Badge>}
            <span className="text-xs text-muted-foreground">Posted {fmtWhen(item.posted_at)}{names[item.posted_by] ? ` by ${names[item.posted_by]}` : ""}</span>
          </div>
        </div>
      </button>

      {open && (
        <div className="mt-3 space-y-3">
          <CheckFacts item={item} />
          <Photos item={item} />
          <Flags item={item} />
          <ReceiptFacts item={item} names={names} />
          <TransferNote transfer={transfer} />

          {(item.status === "to_deposit" || item.status === "problem") && (
            <DepositForm item={item} onDone={onChanged} />
          )}

          {item.status === "to_audit" && (
            mine ? (
              <p className="text-sm text-muted-foreground border-t pt-3">You recorded this deposit, so someone else audits it.</p>
            ) : (
              <div className="flex flex-wrap gap-2 border-t pt-3">
                {flags.length === 0 ? (
                  <Button onClick={() => act(() => auditDeposits({ ids: [item.id], action: "approve" }), "Approved").catch(() => {})}>
                    <CheckCircle2 className="w-4 h-4 mr-2" /> Approve
                  </Button>
                ) : (
                  <NoteAction label="Approve anyway" placeholder="Why is this still right?"
                    onSubmit={(note) => act(() => auditDeposits({ ids: [item.id], action: "approve", note }), "Approved")} />
                )}
                <NoteAction label="Mark a problem" variant="destructive" placeholder="What is wrong? (e.g. went to Vita Bella, needs a transfer)"
                  onSubmit={(note) => act(() => auditDeposits({ ids: [item.id], action: "problem", note }), problemOutcome)} />
              </div>
            )
          )}

          {item.status === "problem" && !mine && !transferIsOpen(transfer) && (
            <div className="border-t pt-3">
              <NoteAction label="Resolve" placeholder="How was it fixed? (e.g. transferred to the right account on 12/16)"
                onSubmit={(note) => act(() => auditDeposits({ ids: [item.id], action: "resolve", note }), "Resolved")} />
            </div>
          )}

          {item.status === "to_deposit" && (
            <div className="border-t pt-3">
              <NoteAction label="Not mobile depositing this check" placeholder="Why? (e.g. deposited at the branch, check returned)"
                variant="ghost"
                onSubmit={(reason) => act(() => removeDeposit({ id: item.id, reason }), "Taken out of the queue")} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function CheckDeposits() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const openId = params.get("id");
  const query = useQuery({ queryKey: ["check-deposits"], queryFn: () => fetchCheckDeposits() });
  const transfersQ = useQuery({ queryKey: ["check-deposits", "transfers"], queryFn: () => fetchCheckDepositTransfers() });
  const transfers = useMemo(() => transferByDeposit(transfersQ.data), [transfersQ.data]);
  const recordedIds = useMemo(() => (query.data?.items || []).filter((i) => i.receipt_path).map((i) => i.id).sort(),
    [query.data]);
  const readsQ = useQuery({
    queryKey: ["check-deposits", "reads", recordedIds],
    queryFn: () => fetchReceiptReads(recordedIds),
    enabled: recordedIds.length > 0,
  });
  const items = useMemo(() => attachReads(query.data?.items || [], readsQ.data), [query.data, readsQ.data]);
  const me = query.data?.me || null;
  const names = query.data?.names || {};
  const counts = countsByTab(items);

  const openItem = openId ? items.find((i) => i.id === openId) : null;
  const defaultTab = openItem ? (openItem.status === "approved" || openItem.status === "removed" ? "done" : openItem.status)
    : counts.to_deposit > 0 ? "to_deposit" : counts.to_audit > 0 ? "to_audit" : counts.problem > 0 ? "problem" : "to_deposit";
  const [tabChoice, setTabChoice] = useState(null);
  const tab = tabChoice || defaultTab;
  const shown = itemsForTab(items, tab);
  const matched = approvableMatchedIds(items, me);
  const [bulkBusy, setBulkBusy] = useState(false);

  const refresh = () => qc.invalidateQueries({ queryKey: ["check-deposits"] });

  const approveMatched = async () => {
    setBulkBusy(true);
    try {
      await auditDeposits({ ids: matched, action: "approve" });
      toast({ title: `Approved ${matched.length} matched deposit${matched.length === 1 ? "" : "s"}` });
      refresh();
    } catch (err) {
      toast({ title: "Not saved", description: explainDepositError(err), variant: "destructive" });
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto">
      <PageHeader title="Check Deposits"
        description="Every posted check: deposit it, save the bank's receipt, then someone else audits it.">
        <Button variant="outline" size="sm" onClick={refresh} disabled={query.isFetching}>
          <RefreshCw className={`w-4 h-4 mr-1 ${query.isFetching ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </PageHeader>

      <div className="flex gap-1 overflow-x-auto mb-4 border-b">
        {TABS.map((t) => (
          <button key={t.key} type="button"
            onClick={() => { setTabChoice(t.key); if (openId) setParams({}, { replace: true }); }}
            className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 -mb-px ${tab === t.key ? "border-primary font-semibold" : "border-transparent text-muted-foreground"}`}>
            {t.label}{t.key !== "done" && counts[t.key] > 0 ? ` (${counts[t.key]})` : ""}
          </button>
        ))}
      </div>

      {query.isLoading && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</p>}
      {query.error && <p className="text-sm text-red-700">{explainDepositError(query.error)}</p>}

      {tab === "to_audit" && matched.length > 1 && !readsQ.isFetching && !readsQ.isError && (
        <Button className="mb-3 w-full sm:w-auto" onClick={approveMatched} disabled={bulkBusy}>
          {bulkBusy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <CheckCircle2 className="w-4 h-4 mr-2" />}
          Approve all {matched.length} that match
        </Button>
      )}

      {!query.isLoading && shown.length === 0 && (
        <p className="py-10 text-center text-sm text-muted-foreground">
          {tab === "to_deposit" ? "No checks waiting to be deposited." : tab === "to_audit" ? "Nothing waiting for audit." : tab === "problem" ? "No problems." : "Nothing settled in the last 45 days."}
        </p>
      )}

      <div className="space-y-3">
        {shown.map((item) => (
          <DepositCard key={item.id} item={item} me={me} names={names} openId={openId} onChanged={refresh}
            transfer={transfers[item.id]} />
        ))}
      </div>
    </div>
  );
}
