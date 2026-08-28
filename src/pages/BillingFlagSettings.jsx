import React, { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/components/ui/use-toast";
import { Plus, Pencil, Trash2, Lock } from "lucide-react";
import {
  BILLING_FLAG_COLORS,
  getBillingFlagChipClass,
  getBillingFlagSwatchClass,
} from "@/lib/billingFlags";

const EMPTY = {
  name: "", group_key: "custom", color: "slate", description: "",
  is_active: true, sort_order: 100,
};

/**
 * Settings > Billing Flags — the billing-flag catalog.
 *
 * Admin-editable so a new flag never needs a code change: the chip color comes
 * from the `color` column, which this screen sets.
 *
 * Derived flags (is_derived) are shown but only partly editable. Their name,
 * group and derived_rule_key are the contract sync_resident_billing_flags()
 * matches on — renaming or regrouping one would silently stop it being applied
 * — so only color and sort order are writable there.
 */
export default function BillingFlagSettings() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteUsage, setDeleteUsage] = useState(null);

  const { data: groups = [] } = useQuery({
    queryKey: ["billing-flag-groups"],
    queryFn: () => base44.entities.BillingFlagGroup.list("sort_order"),
  });

  const { data: flags = [], isLoading } = useQuery({
    queryKey: ["billing-flags"],
    queryFn: () => base44.entities.BillingFlag.list("sort_order"),
  });

  const groupByKey = useMemo(
    () => Object.fromEntries(groups.map(g => [g.key, g])),
    [groups],
  );

  const rows = useMemo(() => {
    return [...flags].sort((a, b) => {
      const ga = groupByKey[a.group_key]?.sort_order ?? 9999;
      const gb = groupByKey[b.group_key]?.sort_order ?? 9999;
      if (ga !== gb) return ga - gb;
      if ((a.sort_order ?? 9999) !== (b.sort_order ?? 9999)) return (a.sort_order ?? 9999) - (b.sort_order ?? 9999);
      return (a.name || "").localeCompare(b.name || "");
    });
  }, [flags, groupByKey]);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["billing-flags"] });

  const saveMutation = useMutation({
    mutationFn: async (data) => {
      const payload = editing?.is_derived
        // Derived rows: color + sort order only. Everything else is the sync
        // function's contract.
        ? { color: data.color, sort_order: Number(data.sort_order) || 0 }
        : {
            name: (data.name || "").trim(),
            group_key: data.group_key,
            color: data.color,
            description: (data.description || "").trim() || null,
            is_active: data.is_active !== false,
            sort_order: Number(data.sort_order) || 0,
          };
      if (!editing && !payload.name) throw new Error("A flag name is required");
      return editing
        ? base44.entities.BillingFlag.update(editing.id, payload)
        : base44.entities.BillingFlag.create(payload);
    },
    onSuccess: () => {
      invalidate();
      setEditorOpen(false);
      setEditing(null);
      setForm(EMPTY);
      toast({ title: editing ? "Flag updated" : "Flag created" });
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const toggleActiveMutation = useMutation({
    mutationFn: ({ id, is_active }) => base44.entities.BillingFlag.update(id, { is_active }),
    onSuccess: invalidate,
    onError: (err) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.BillingFlag.delete(id),
    onSuccess: () => {
      invalidate();
      setDeleteTarget(null);
      setDeleteUsage(null);
      toast({ title: "Flag deleted" });
    },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const openNew = () => { setEditing(null); setForm(EMPTY); setEditorOpen(true); };
  const openEdit = (flag) => {
    setEditing(flag);
    setForm({
      name: flag.name || "",
      group_key: flag.group_key || "custom",
      color: flag.color || "slate",
      description: flag.description || "",
      is_active: flag.is_active !== false,
      sort_order: flag.sort_order ?? 100,
    });
    setEditorOpen(true);
  };

  // Count the resident assignments BEFORE offering the delete, so the warning
  // can say exactly how many chips would disappear.
  const askDelete = async (flag) => {
    setDeleteTarget(flag);
    setDeleteUsage(null);
    try {
      setDeleteUsage(await base44.entities.ResidentBillingFlag.count({ billing_flag_id: flag.id }));
    } catch {
      setDeleteUsage("unknown");
    }
  };

  return (
    <div className="p-6">
      <PageHeader
        title="Billing Flags"
        description="The billing-flag catalog. Chips on a resident render in the color set here — adding a flag needs no code change."
      >
        <Button onClick={openNew}><Plus className="w-4 h-4 mr-1.5" />New Flag</Button>
      </PageHeader>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Group</TableHead>
                <TableHead>Color</TableHead>
                <TableHead>Active</TableHead>
                <TableHead className="w-24">Sort</TableHead>
                <TableHead className="w-28 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableRow><TableCell colSpan={6} className="text-muted-foreground">Loading…</TableCell></TableRow>
              )}
              {!isLoading && rows.length === 0 && (
                <TableRow><TableCell colSpan={6} className="text-muted-foreground">No billing flags yet.</TableCell></TableRow>
              )}
              {rows.map(flag => (
                <TableRow key={flag.id}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Badge className={`border-transparent ${getBillingFlagChipClass(flag.color)}`}>{flag.name}</Badge>
                      {flag.is_derived && (
                        <span
                          className="inline-flex items-center gap-1 text-xs text-muted-foreground"
                          title={`Set automatically (rule: ${flag.derived_rule_key || "—"})`}
                        >
                          <Lock className="w-3 h-3" />Derived
                        </span>
                      )}
                    </div>
                    {flag.description && (
                      <p className="text-xs text-muted-foreground mt-1">{flag.description}</p>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">
                    {groupByKey[flag.group_key]?.label || flag.group_key}
                  </TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-2 text-sm">
                      <span className={`w-4 h-4 rounded-full ${getBillingFlagSwatchClass(flag.color)}`} />
                      {flag.color}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={flag.is_active !== false}
                      onCheckedChange={(v) => toggleActiveMutation.mutate({ id: flag.id, is_active: v })}
                    />
                  </TableCell>
                  <TableCell className="text-sm">{flag.sort_order}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(flag)}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-destructive"
                      onClick={() => askDelete(flag)}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Editor */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Billing Flag" : "New Billing Flag"}</DialogTitle>
            {editing?.is_derived && (
              <DialogDescription>
                This flag is set automatically from the billing profile. Its name, group and
                rule are fixed — only the color and sort order can change.
              </DialogDescription>
            )}
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Name</Label>
              <Input
                className="mt-1"
                value={form.name}
                disabled={!!editing?.is_derived}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div>
              <Label>Group</Label>
              <Select
                value={form.group_key}
                disabled={!!editing?.is_derived}
                onValueChange={v => setForm(f => ({ ...f, group_key: v }))}
              >
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {groups.map(g => (
                    <SelectItem key={g.key} value={g.key}>{g.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {editing?.is_derived && (
              <div>
                <Label>Derived rule</Label>
                <Input className="mt-1 font-mono" value={editing.derived_rule_key || ""} readOnly disabled />
              </div>
            )}
            <div>
              <Label>Color</Label>
              <div className="flex flex-wrap gap-2 mt-1">
                {BILLING_FLAG_COLORS.map(c => (
                  <button
                    key={c}
                    type="button"
                    aria-label={c}
                    title={c}
                    onClick={() => setForm(f => ({ ...f, color: c }))}
                    className={`w-7 h-7 rounded-full ${getBillingFlagSwatchClass(c)} ${
                      form.color === c ? "ring-2 ring-offset-2 ring-foreground" : ""
                    }`}
                  />
                ))}
              </div>
            </div>
            <div>
              <Label>Description</Label>
              <Textarea
                rows={2}
                className="mt-1"
                disabled={!!editing?.is_derived}
                value={form.description}
                onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Sort order</Label>
                <Input
                  type="number"
                  className="mt-1"
                  value={form.sort_order}
                  onChange={e => setForm(f => ({ ...f, sort_order: e.target.value }))}
                />
              </div>
              <div className="flex items-end gap-2 pb-1">
                <Switch
                  checked={form.is_active}
                  disabled={!!editing?.is_derived}
                  onCheckedChange={v => setForm(f => ({ ...f, is_active: v }))}
                />
                <Label>Active</Label>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditorOpen(false)}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate(form)} disabled={saveMutation.isPending}>
              {saveMutation.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete — always states the resident-assignment count first */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => { if (!o) { setDeleteTarget(null); setDeleteUsage(null); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{deleteTarget?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteUsage === null && "Checking how many residents carry this flag…"}
              {deleteUsage === "unknown" && "Could not check how many residents carry this flag. Deleting removes it from every resident that has it."}
              {typeof deleteUsage === "number" && deleteUsage > 0 && (
                <>
                  <strong>{deleteUsage} resident{deleteUsage === 1 ? "" : "s"}</strong> currently
                  carry this flag. Deleting it removes the flag from every one of them. This
                  cannot be undone — deactivate it instead if you only want to stop it being
                  assigned to anyone new.
                </>
              )}
              {deleteUsage === 0 && "No residents carry this flag. It is safe to delete."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleteUsage === null || deleteMutation.isPending}
              onClick={() => deleteMutation.mutate(deleteTarget.id)}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
