import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { Plus, Trash2, CheckCircle, XCircle, Pencil } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import FinanceWrapper from "@/components/finance/FinanceWrapper";
import ScopeSelector from "@/components/finance/ScopeSelector";
import { useLLC } from "@/components/finance/LLCContext";
import { formatCurrency, safeFormat, generateUID } from "@/lib/financeUtils";
import { useToast } from "@/components/ui/use-toast";

const EMPTY_LINE = () => ({ _key: generateUID(), account_id: "", debit: "", credit: "", memo: "" });

function JournalDialog({ entry, onClose }) {
  const { currentLLC, selectedLLCId, autoPopulateLLCId } = useLLC();
  const { toast } = useToast();
  const qc = useQueryClient();

  const today = format(new Date(), "yyyy-MM-dd");
  const [date, setDate] = useState(entry?.date || today);
  const [memo, setMemo] = useState(entry?.memo || "");
  const [lines, setLines] = useState(entry?._lines || [EMPTY_LINE(), EMPTY_LINE()]);

  const { data: accounts = [] } = useQuery({
    queryKey: ["coa", selectedLLCId],
    queryFn: () => base44.entities.ChartOfAccounts.filter({ llc_id: selectedLLCId === "all" ? undefined : selectedLLCId, active: true }, "code"),
    enabled: selectedLLCId !== "all",
  });

  const totalDebit  = lines.reduce((s, l) => s + (parseFloat(l.debit)  || 0), 0);
  const totalCredit = lines.reduce((s, l) => s + (parseFloat(l.credit) || 0), 0);
  const balanced = Math.abs(totalDebit - totalCredit) < 0.01;

  function updateLine(key, field, val) {
    setLines(prev => prev.map(l => {
      if (l._key !== key) return l;
      const updated = { ...l, [field]: val };
      if (field === "debit" && val) updated.credit = "";
      if (field === "credit" && val) updated.debit = "";
      return updated;
    }));
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      const jeData = autoPopulateLLCId({ date, memo, external_uid: generateUID() });
      let je;
      if (entry?.id) {
        je = await base44.entities.JournalEntry.update(entry.id, { date, memo });
        // delete old lines
        const oldLines = await base44.entities.JournalLine.filter({ journal_entry_id: entry.id });
        await Promise.all(oldLines.map(l => base44.entities.JournalLine.delete(l.id)));
      } else {
        je = await base44.entities.JournalEntry.create(jeData);
      }
      await Promise.all(lines.map(l =>
        base44.entities.JournalLine.create(autoPopulateLLCId({
          journal_entry_id: je.id,
          account_id: l.account_id,
          debit: parseFloat(l.debit) || 0,
          credit: parseFloat(l.credit) || 0,
          memo: l.memo,
        }))
      ));
    },
    onSuccess: () => {
      toast({ title: entry?.id ? "Entry updated" : "Entry created" });
      qc.invalidateQueries(["journal-entries"]);
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>{entry?.id ? "Edit Journal Entry" : "New Journal Entry"}</DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <Label className="text-xs mb-1 block">Date</Label>
            <Input type="date" value={date} onChange={e => setDate(e.target.value)} className="h-8 text-xs" />
          </div>
          <div>
            <Label className="text-xs mb-1 block">Memo</Label>
            <Input value={memo} onChange={e => setMemo(e.target.value)} placeholder="Description..." className="h-8 text-xs" />
          </div>
        </div>

        <div className="border border-border rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Account</TableHead>
                <TableHead>Line Memo</TableHead>
                <TableHead className="text-right w-28">Debit</TableHead>
                <TableHead className="text-right w-28">Credit</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map(line => (
                <TableRow key={line._key}>
                  <TableCell>
                    <Select value={line.account_id} onValueChange={v => updateLine(line._key, "account_id", v)}>
                      <SelectTrigger className="h-7 text-xs"><SelectValue placeholder="Select account" /></SelectTrigger>
                      <SelectContent>
                        {accounts.map(a => <SelectItem key={a.id} value={a.id}>{a.code} — {a.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Input value={line.memo} onChange={e => updateLine(line._key, "memo", e.target.value)} className="h-7 text-xs" placeholder="Note..." />
                  </TableCell>
                  <TableCell>
                    <Input type="number" step="0.01" value={line.debit} onChange={e => updateLine(line._key, "debit", e.target.value)} className="h-7 text-xs text-right" placeholder="0.00" />
                  </TableCell>
                  <TableCell>
                    <Input type="number" step="0.01" value={line.credit} onChange={e => updateLine(line._key, "credit", e.target.value)} className="h-7 text-xs text-right" placeholder="0.00" />
                  </TableCell>
                  <TableCell>
                    <Button size="icon" variant="ghost" className="h-7 w-7" disabled={lines.length <= 2}
                      onClick={() => setLines(p => p.filter(l => l._key !== line._key))}>
                      <Trash2 className="w-3.5 h-3.5 text-destructive" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              <TableRow className="bg-muted/30">
                <TableCell colSpan={2} className="text-xs text-muted-foreground font-medium">
                  <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setLines(p => [...p, EMPTY_LINE()])}>
                    <Plus className="w-3 h-3 mr-1" /> Add Line
                  </Button>
                </TableCell>
                <TableCell className="text-right font-mono text-sm font-semibold">{formatCurrency(totalDebit)}</TableCell>
                <TableCell className="text-right font-mono text-sm font-semibold">{formatCurrency(totalCredit)}</TableCell>
                <TableCell>
                  {balanced
                    ? <CheckCircle className="w-4 h-4 text-emerald-500" />
                    : <XCircle className="w-4 h-4 text-red-500" />
                  }
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
        <p className={`text-xs mt-1 ${balanced ? "text-emerald-600" : "text-red-500"}`}>
          {balanced ? "✓ Balanced" : "✗ Out of balance — debits must equal credits"}
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!balanced || saveMutation.isPending} onClick={() => saveMutation.mutate()}>
            {saveMutation.isPending ? "Saving..." : "Save Entry"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function GLInner() {
  const { scopeLLCIds, selectedLLCId } = useLLC();
  const [dialog, setDialog] = useState(null); // null | {} | entry

  const { data: entries = [], isLoading } = useQuery({
    queryKey: ["journal-entries", scopeLLCIds],
    queryFn: () => base44.entities.JournalEntry.list("-date", 100),
  });

  const scoped = useMemo(() => entries.filter(e => scopeLLCIds.includes(e.llc_id)), [entries, scopeLLCIds]);

  async function handleEdit(entry) {
    const lines = await base44.entities.JournalLine.filter({ journal_entry_id: entry.id });
    setDialog({ ...entry, _lines: lines.map(l => ({ ...l, _key: l.id })) });
  }

  return (
    <div>
      <PageHeader title="GL Journal Entries" description="Manual general ledger adjustments — debits must equal credits">
        <div className="flex items-center gap-2">
          <ScopeSelector />
          <Button size="sm" onClick={() => setDialog({})}>
            <Plus className="w-3.5 h-3.5 mr-1.5" /> New Entry
          </Button>
        </div>
      </PageHeader>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : scoped.length === 0 ? (
            <EmptyState icon={Pencil} title="No journal entries" description="Create the first general ledger entry." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Memo</TableHead>
                  <TableHead className="w-16"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {scoped.map(e => (
                  <TableRow key={e.id}>
                    <TableCell className="text-xs">{safeFormat(e.date)}</TableCell>
                    <TableCell className="text-sm">{e.memo || <span className="text-muted-foreground italic">No memo</span>}</TableCell>
                    <TableCell>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => handleEdit(e)}>Edit</Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {dialog !== null && <JournalDialog entry={Object.keys(dialog).length ? dialog : null} onClose={() => setDialog(null)} />}
    </div>
  );
}

export default function FinanceGL() {
  return <FinanceWrapper><GLInner /></FinanceWrapper>;
}