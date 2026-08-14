import React, { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Timezone-safe year*12+month from a YYYY-MM(-DD) string; null when unparseable.
// Mirrors the helper on BedLeaseDetail so month math lines up.
function monthIndex(val) {
  const s = String(val ?? "");
  const m = /^(\d{4})-(\d{2})/.exec(s);
  if (m) return Number(m[1]) * 12 + (Number(m[2]) - 1);
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.getFullYear() * 12 + d.getMonth();
}
function formatMonth(idx) {
  if (idx == null) return "—";
  return new Date(Math.floor(idx / 12), idx % 12, 1)
    .toLocaleDateString("en-US", { month: "short", year: "numeric" });
}
function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Record a payout to a bed-lease home. One resident per submission; multiple
// months are fine (e.g. an advance covering May + June). Every write goes
// through the record_bed_lease_payout RPC — no direct table writes here.
export default function RecordPayoutModal({
  facilityId,
  homeName,
  obligations,
  residentNameFor,
  departedResidentIds = [],
  initialResidentId = "",
  initialSelectedIds = [],
  onRecorded,
  onClose,
}) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [residentId, setResidentId] = useState(initialResidentId || "");
  const [selectedIds, setSelectedIds] = useState(initialSelectedIds || []);
  const [amount, setAmount] = useState("");
  const [amountEdited, setAmountEdited] = useState(false);
  const [sendDate, setSendDate] = useState(() => todayStr());
  const [reference, setReference] = useState("");
  const [memo, setMemo] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const currentMonthIdx = new Date().getFullYear() * 12 + new Date().getMonth();

  // Residents with at least one unpaid obligation at this home, named (covers
  // moved-out residents via the passed resolver), sorted by name. Discharged and
  // unplaced residents stay in the list — we still owe the home for the months
  // they occupied the bed — and are tagged so staff know who they're paying for.
  const departedIds = useMemo(
    () => new Set(departedResidentIds || []),
    [departedResidentIds],
  );
  const residentOptions = useMemo(() => {
    const byId = new Map();
    for (const o of obligations || []) {
      if (o.status === "paid" || !o.resident_id) continue;
      const cur = byId.get(o.resident_id) || { id: o.resident_id, count: 0 };
      cur.count += 1;
      byId.set(o.resident_id, cur);
    }
    return [...byId.values()]
      .map(r => ({ ...r, name: residentNameFor(r.id), departed: departedIds.has(r.id) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [obligations, residentNameFor, departedIds]);

  // Unpaid months for the selected resident, oldest first.
  const monthOptions = useMemo(() => {
    if (!residentId) return [];
    return (obligations || [])
      .filter(o => o.resident_id === residentId && o.status !== "paid")
      .map(o => {
        const idx = monthIndex(o.service_month);
        return { id: o.id, idx, amount: Number(o.amount_owed) || 0, isFuture: idx != null && idx > currentMonthIdx };
      })
      .sort((a, b) => (a.idx ?? Infinity) - (b.idx ?? Infinity));
  }, [obligations, residentId, currentMonthIdx]);

  const selectedSum = useMemo(
    () => monthOptions.filter(m => selectedIds.includes(m.id)).reduce((s, m) => s + m.amount, 0),
    [monthOptions, selectedIds],
  );

  // Keep Amount defaulted to the selected sum until the user hand-edits it.
  useEffect(() => {
    if (!amountEdited) setAmount(selectedSum ? selectedSum.toFixed(2) : "");
  }, [selectedSum, amountEdited]);

  const amountNum = Number(amount);
  const amountMismatch = selectedIds.length > 0 && Number.isFinite(amountNum) && Math.abs(amountNum - selectedSum) > 0.005;
  const canSave = !!residentId && selectedIds.length >= 1 && amountNum > 0 && !!sendDate && !submitting;

  function handleResidentChange(v) {
    setResidentId(v);
    setSelectedIds([]);
    setAmountEdited(false);
  }
  function toggleMonth(oid) {
    setSelectedIds(prev => (prev.includes(oid) ? prev.filter(x => x !== oid) : [...prev, oid]));
  }

  async function handleSave() {
    if (!canSave) return;
    setSubmitting(true);
    const { error } = await supabase.rpc("record_bed_lease_payout", {
      p_facility_id: facilityId,
      p_resident_id: residentId,
      p_amount: amountNum,
      p_send_date: sendDate,
      p_reference: reference.trim(),
      p_memo: memo.trim(),
      p_obligation_ids: selectedIds,
    });
    setSubmitting(false);

    if (error) {
      toast({ title: "Couldn't record payout", description: error.message, variant: "destructive" });
      return;
    }

    toast({
      title: "Payout recorded",
      description: `${selectedIds.length} month${selectedIds.length === 1 ? "" : "s"} marked paid · ${usd.format(amountNum)}`,
    });

    // Refresh detail + dashboard so newly-paid months turn green immediately.
    // Prefix match invalidates the facility-scoped variants of each key.
    for (const key of [
      ["bed-lease-obligations"],
      ["bed-lease-payout-payments"],
      ["bed-lease-monthly-owed"],
      ["bed-lease-ledger-residents"],
      ["bl-payout-dash-obligations"],
      ["bl-payout-dash-mc-invoices"],
      // Payouts Due panel — the sweep only resolves the alert on its next daily
      // run, so the panel hides paid obligations itself off this refetch.
      ["bl-payouts-due-alerts"],
    ]) {
      qc.invalidateQueries({ queryKey: key });
    }

    // Let the caller drop the just-paid obligations optimistically, ahead of the
    // refetch. Only fires on a successful RPC — never on cancel.
    onRecorded?.(selectedIds);

    onClose();
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Record Payout{homeName ? ` — ${homeName}` : ""}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1 max-h-[70vh] overflow-y-auto">
          {/* Resident */}
          <div>
            <Label className="text-xs mb-1 block">Resident</Label>
            {residentOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">No unpaid obligations for this home.</p>
            ) : (
              <Select value={residentId} onValueChange={handleResidentChange}>
                <SelectTrigger className="h-9 text-sm">
                  <SelectValue placeholder="Select a resident…" />
                </SelectTrigger>
                <SelectContent>
                  {residentOptions.map(r => (
                    <SelectItem key={r.id} value={r.id}>
                      <span className="flex items-center gap-1.5">
                        <span>{r.name} ({r.count} unpaid)</span>
                        {r.departed && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-gray-200 text-gray-700">
                            Discharged
                          </span>
                        )}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* Months */}
          {residentId && (
            <div>
              <Label className="text-xs mb-1 block">Months</Label>
              {monthOptions.length === 0 ? (
                <p className="text-sm text-muted-foreground">No unpaid months for this resident.</p>
              ) : (
                <>
                  <div className="rounded-md border divide-y max-h-52 overflow-y-auto">
                    {monthOptions.map(m => {
                      const checked = selectedIds.includes(m.id);
                      return (
                        <label
                          key={m.id}
                          className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-accent/40"
                        >
                          <Checkbox checked={checked} onCheckedChange={() => toggleMonth(m.id)} />
                          <span className="text-sm flex-1">{formatMonth(m.idx)}</span>
                          {m.isFuture && (
                            <Badge variant="outline" className="text-[10px] bg-blue-50 text-blue-700 border-blue-200">
                              prepaid
                            </Badge>
                          )}
                          <span className="text-sm font-medium shrink-0">{usd.format(m.amount)}</span>
                        </label>
                      );
                    })}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1.5">
                    Selected: <span className="font-medium text-foreground">{usd.format(selectedSum)}</span>
                    {" · "}{selectedIds.length} month{selectedIds.length === 1 ? "" : "s"}
                  </p>
                </>
              )}
            </div>
          )}

          {/* Amount */}
          <div>
            <Label className="text-xs mb-1 block">Amount</Label>
            <Input
              type="number"
              min="0"
              step="0.01"
              value={amount}
              onChange={e => { setAmount(e.target.value); setAmountEdited(true); }}
              placeholder="0.00"
              className="h-9 text-sm"
            />
            {amountMismatch && (
              <p className="text-xs text-amber-600 mt-1 flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Amount differs from selected months ({usd.format(selectedSum)}) — recording as partial/adjusted.
              </p>
            )}
          </div>

          {/* Send date */}
          <div>
            <Label className="text-xs mb-1 block">Send date</Label>
            <Input
              type="date"
              value={sendDate}
              onChange={e => setSendDate(e.target.value)}
              className="h-9 text-sm"
            />
          </div>

          {/* Reference */}
          <div>
            <Label className="text-xs mb-1 block">Chase reference / check # <span className="text-muted-foreground">(optional)</span></Label>
            <Input
              value={reference}
              onChange={e => setReference(e.target.value)}
              placeholder="e.g. Chase txn #55123"
              className="h-9 text-sm"
            />
          </div>

          {/* Memo */}
          <div>
            <Label className="text-xs mb-1 block">Memo <span className="text-muted-foreground">(optional)</span></Label>
            <Textarea
              value={memo}
              onChange={e => setMemo(e.target.value)}
              placeholder="Any note for this payout…"
              className="text-sm min-h-[60px]"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button onClick={handleSave} disabled={!canSave}>
            {submitting ? "Recording…" : "Record Payout"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
