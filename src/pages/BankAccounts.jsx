import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import { Plus, Pencil, Building2, CreditCard, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";

const EMPTY = {
  account_name: "", bank_name: "", account_type: "Checking",
  last_four: "", llc_id: "", notes: "", active: true,
};

const TYPE_LABELS = { Checking: "Checking", Savings: "Savings" };
const TYPE_COLORS = { Checking: "bg-blue-50 text-blue-700", Savings: "bg-emerald-50 text-emerald-700" };

export default function BankAccounts() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY);

  const { data: accounts = [], isLoading } = useQuery({
    queryKey: ["bank-accounts-all"],
    queryFn: () => base44.entities.BankAccount.list("account_name", 200),
  });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list("name") });
  const llcMap = Object.fromEntries(llcs.map(l => [l.id, l]));

  const saveMutation = useMutation({
    mutationFn: (data) => {
      return editing
        ? base44.entities.BankAccount.update(editing.id, data)
        : base44.entities.BankAccount.create(data);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank-accounts-all"] });
      qc.invalidateQueries({ queryKey: ["bank-accounts"] });
      setOpen(false); setEditing(null); setForm(EMPTY);
      toast({ title: editing ? "Account updated" : "Account added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.BankAccount.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank-accounts-all"] });
      qc.invalidateQueries({ queryKey: ["bank-accounts"] });
      setOpen(false); setEditing(null); setForm(EMPTY);
      toast({ title: "Account deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const openNew = () => { setEditing(null); setForm(EMPTY); setOpen(true); };
  const openEdit = (a) => {
    setEditing(a);
    setForm({ ...EMPTY, ...a });
    setOpen(true);
  };

  // Group by LLC
  // BankAccount.llc_id stores the canonical custom code (e.g. "LLC-0001")
  // per CLAUDE.md §3 rule 3, with a fallback to entity id for legacy records
  // that pre-date the canonicalization. Match against either form so the
  // grouping survives a mixed dataset until the wipe+reimport completes.
  const matchesLlc = (acctLlcId, llc) => acctLlcId === (llc.llc_id || llc.id) || acctLlcId === llc.id;
  const byLLC = llcs.map(llc => ({
    llc,
    accounts: accounts.filter(a => matchesLlc(a.llc_id, llc)),
  })).filter(g => g.accounts.length > 0);
  const unassigned = accounts.filter(a => !a.llc_id || !llcs.find(l => matchesLlc(a.llc_id, l)));

  return (
    <div>
      <PageHeader title="Bank Accounts" description="Manage bank accounts linked to each LLC. Transactions auto-assign LLC from account.">
        <Button size="sm" onClick={openNew}><Plus className="w-3.5 h-3.5 mr-1.5" />Add Account</Button>
      </PageHeader>

      {/* Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mb-6">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Total Accounts</p>
            <p className="text-2xl font-bold mt-1">{accounts.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Active</p>
            <p className="text-2xl font-bold text-emerald-600 mt-1">{accounts.filter(a => a.active !== false).length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Plaid Connected</p>
            <p className="text-2xl font-bold text-primary mt-1">{accounts.filter(a => a.plaid_connected).length}</p>
          </CardContent>
        </Card>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : (
        <div className="space-y-6">
          {byLLC.map(({ llc, accounts: llcAccounts }) => (
            <div key={llc.id}>
              <div className="flex items-center gap-2 mb-3">
                <Building2 className="w-4 h-4 text-muted-foreground" />
                <h3 className="text-sm font-semibold text-foreground">{llcShortName(llc)}</h3>
                <span className="text-xs text-muted-foreground">({llcAccounts.length} accounts)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {llcAccounts.map(acc => (
                  <Card key={acc.id} className={acc.status !== "active" ? "opacity-60" : ""}>
                    <CardContent className="p-4">
                      <div className="flex items-start justify-between mb-2">
                        <div>
                          <p className="text-sm font-medium text-foreground">{acc.account_name}</p>
                          <p className="text-xs text-muted-foreground">{acc.bank_name || "—"}{acc.last_four ? ` ···${acc.last_four}` : ""}</p>
                        </div>
                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(acc)}>
                          <Pencil className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap mt-2">
                        <Badge variant="outline" className={`text-xs ${TYPE_COLORS[acc.account_type] || "bg-gray-100 text-gray-600"}`}>
                          {TYPE_LABELS[acc.account_type] || acc.account_type}
                        </Badge>
                        {acc.active === false && (
                          <Badge variant="outline" className="text-xs bg-gray-100 text-gray-600">Inactive</Badge>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          ))}

          {unassigned.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-muted-foreground mb-3">Unassigned</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {unassigned.map(acc => (
                  <Card key={acc.id}>
                    <CardContent className="p-4">
                      <div className="flex items-start justify-between">
                        <p className="text-sm font-medium">{acc.account_name}</p>
                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(acc)}>
                          <Pencil className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                      <Badge variant="outline" className="text-xs mt-2 bg-red-50 text-red-600">No LLC assigned</Badge>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          )}

          {accounts.length === 0 && (
            <Card>
              <CardContent className="p-12 text-center">
                <CreditCard className="w-10 h-10 text-muted-foreground/40 mx-auto mb-3" />
                <p className="text-sm font-medium text-muted-foreground">No bank accounts configured</p>
                <p className="text-xs text-muted-foreground/70 mt-1 mb-4">Add accounts to enable LLC-level transaction tracking</p>
                <Button size="sm" onClick={openNew}><Plus className="w-3.5 h-3.5 mr-1.5" />Add First Account</Button>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Dialog */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Bank Account" : "Add Bank Account"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <Label>Account Name *</Label>
                <Input value={form.account_name} onChange={e => setForm({ ...form, account_name: e.target.value })} placeholder="e.g. LLC-001 Operating" />
              </div>
              <div>
                <Label>Bank Name *</Label>
                <Select value={form.bank_name} onValueChange={v => setForm({ ...form, bank_name: v })}>
                  <SelectTrigger><SelectValue placeholder="Select bank" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Wells Fargo">Wells Fargo</SelectItem>
                    <SelectItem value="Chase">Chase</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Last 4 Digits</Label>
                <Input value={form.last_four} onChange={e => setForm({ ...form, last_four: e.target.value })} placeholder="1234" maxLength={4} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Account Type *</Label>
                <Select value={form.account_type} onValueChange={v => setForm({ ...form, account_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Checking">Checking</SelectItem>
                    <SelectItem value="Savings">Savings</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Active</Label>
                <Select value={form.active === false ? "false" : "true"} onValueChange={v => setForm({ ...form, active: v === "true" })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="true">Active</SelectItem>
                    <SelectItem value="false">Inactive</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>LLC * (auto-assigns LLC to all transactions)</Label>
              <Select value={form.llc_id} onValueChange={v => setForm({ ...form, llc_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select LLC" /></SelectTrigger>
                <SelectContent>
                  {/* Value = canonical custom llc_id (CLAUDE.md §3 rule 3); falls back to entity id only when the LLC has no canonical code. */}
                  {sortLlcsByLabel(llcs).map(l => <SelectItem key={l.id} value={l.llc_id || l.id}>{llcShortName(l)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Notes</Label>
              <Input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Optional notes" />
            </div>
          </div>
          <DialogFooter className="flex justify-between">
            <div>
              {editing && (
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    if (confirm(`Delete "${editing.account_name}"? This cannot be undone.`)) {
                      deleteMutation.mutate(editing.id);
                    }
                  }}
                  disabled={deleteMutation.isPending}
                >
                  <Trash2 className="w-3.5 h-3.5 mr-1.5" />Delete
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate(form)} disabled={!form.account_name || !form.llc_id || !form.bank_name || saveMutation.isPending}>
                {saveMutation.isPending ? "Saving..." : "Save"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}