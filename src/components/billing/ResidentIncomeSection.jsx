import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Wallet, Pencil } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { residentIncomeQueryKey } from "@/hooks/useResidentIncome";
import {
  INCOME_SOURCE_OPTIONS,
  incomeSourceLabel,
  formatMonthlyIncome,
  needsReverification,
} from "@/lib/residentIncome";

/**
 * RESIDENT INCOME — what this resident actually receives each month.
 *
 * REFERENCE DATA FOR COLLECTIONS. The failure this replaces is a collector on
 * the phone with a family saying "there is no money" and nothing on screen to
 * weigh that against. One line — amount, source, when it was last verified —
 * settles the conversation.
 *
 * IT IS NOT A BILLING INPUT. Nothing here feeds a rate, an invoice, a
 * proration, or a billing profile, and nothing may be wired to. Billing is
 * BillingProfile x Assignment segments (CLAUDE.md §3.6); a resident's income is
 * a fact about the resident, not a term of the arrangement.
 *
 * RENDERS FOR EVERYONE, unlike IncomeSetupSection directly below it, which
 * self-gates to charity-secondary residents. A charity resident gets both cards
 * stacked: this one says what they receive, that one tracks establishing it.
 *
 * Props: resident, onResidentUpdated.
 */
export default function ResidentIncomeSection({ resident, onResidentUpdated }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    monthly_income_amount: "",
    income_source: "",
    income_verified_on: "",
    income_notes: "",
  });

  if (!resident?.id) return null;

  const amount = resident.monthly_income_amount;
  const hasAmount = amount !== null && amount !== undefined && amount !== "";
  const amountLabel = formatMonthlyIncome(amount);
  const sourceLabel = incomeSourceLabel(resident.income_source);
  const verifiedOn = resident.income_verified_on
    ? String(resident.income_verified_on).slice(0, 10)
    : null;
  const stale = needsReverification(verifiedOn);

  const openEdit = () => {
    setForm({
      monthly_income_amount:
        resident.monthly_income_amount === null || resident.monthly_income_amount === undefined
          ? ""
          : String(resident.monthly_income_amount),
      income_source: resident.income_source || "",
      income_verified_on: verifiedOn || "",
      income_notes: resident.income_notes || "",
    });
    setEditOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const rawAmount = String(form.monthly_income_amount).trim();
      const parsedAmount = rawAmount === "" ? null : Number(rawAmount);
      if (parsedAmount !== null && !Number.isFinite(parsedAmount)) {
        throw new Error("Monthly income must be a number");
      }
      // Recording an amount without saying when it was checked leaves a figure
      // nobody can date, so default the verification to today (Pacific — never
      // a UTC ISO slice; see CLAUDE.md §3.10).
      const verified =
        parsedAmount !== null && !form.income_verified_on ? todayLA() : form.income_verified_on || null;

      await base44.entities.Resident.update(resident.id, {
        monthly_income_amount: parsedAmount,
        income_source: form.income_source || null,
        income_verified_on: verified,
        income_notes: form.income_notes.trim() || null,
      });
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: residentIncomeQueryKey(resident.id) });
      onResidentUpdated?.();
      setEditOpen(false);
      toast({ title: "Income updated" });
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="border-slate-200">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-slate-600" />
            <CardTitle className="text-sm font-semibold text-slate-900">Resident Income</CardTitle>
          </div>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={openEdit}>
            <Pencil className="w-3 h-3 mr-1" />Edit
          </Button>
        </div>
      </CardHeader>

      <CardContent className="text-sm">
        {hasAmount ? (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-slate-900">{amountLabel}</span>
            {sourceLabel && <span className="text-muted-foreground">{sourceLabel}</span>}
            {verifiedOn && (
              <span className="text-xs text-muted-foreground">
                verified {format(parseISO(verifiedOn), "MMM d, yyyy")}
              </span>
            )}
            {stale && (
              <Badge className="bg-amber-100 text-amber-700 border-amber-300 border text-[10px]">
                Needs re-verification
              </Badge>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground">Income not recorded</p>
        )}

        {resident.income_notes && (
          <p className="text-xs text-muted-foreground mt-2">{resident.income_notes}</p>
        )}

        <p className="text-xs text-muted-foreground mt-3">
          Reference only — what the resident receives each month. It does not set any rate or
          invoice.
        </p>
      </CardContent>

      {/* Edit dialog */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Edit Resident Income</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="monthly-income">Monthly Income</Label>
              <div className="relative mt-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">$</span>
                <Input
                  id="monthly-income"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  className="pl-6"
                  placeholder="0.00"
                  value={form.monthly_income_amount}
                  onChange={e => setForm(f => ({ ...f, monthly_income_amount: e.target.value }))}
                />
              </div>
            </div>
            <div>
              <Label>Source</Label>
              <Select
                value={form.income_source}
                onValueChange={v => setForm(f => ({ ...f, income_source: v }))}
              >
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select source..." /></SelectTrigger>
                <SelectContent>
                  {INCOME_SOURCE_OPTIONS.map(o => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="income-verified-on">Verified On</Label>
              <Input
                id="income-verified-on"
                type="date"
                className="mt-1"
                value={form.income_verified_on}
                onChange={e => setForm(f => ({ ...f, income_verified_on: e.target.value }))}
              />
              {String(form.monthly_income_amount).trim() !== "" && !form.income_verified_on && (
                <p className="text-xs text-muted-foreground mt-1">Defaults to today if left blank.</p>
              )}
            </div>
            <div>
              <Label htmlFor="income-notes">Notes</Label>
              <Textarea
                id="income-notes"
                className="mt-1"
                rows={3}
                placeholder="e.g. award letter on file; payee is CEPS"
                value={form.income_notes}
                onChange={e => setForm(f => ({ ...f, income_notes: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
