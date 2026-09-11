// Rewritten during the vendor_rule schema reconciliation (follows PR #240).
// The live vendor_rule table's REAL columns are:
//   id, match_pattern, match_type, vendor_id, category_id, facility_id,
//   llc_id, priority, active, notes, created_at, updated_at.
// The previous version of this page wrote a dead legacy shape
//   (vendor_name, expense_category_id, default_allocation_percentage,
//    is_active, allocation_rules, times_used)
// that no live column backs. This page now reads/writes the real schema and is
// consistent with both the inline "Create Rule?" popup and the auto-suggest
// reader in ExpenseCoding.jsx.
// CLAUDE.md §3 rule 3 — llc_id stored here is the canonical custom code.
import { listAll } from "@/lib/paginatedFetch";
import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/use-toast";
import { Plus, Pencil, Trash2, AlertCircle } from "lucide-react";
import VendorRuleCleanupTool from "@/components/admin/VendorRuleCleanupTool";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import { DEFAULT_MATCH_TYPE, DUPLICATE_RULE_MESSAGE, isDuplicateRuleError } from "@/lib/vendorRules";

// match_type drives how match_pattern is tested against the bank-transaction
// text.
//
// "contains" is the DB column's own default and the behaviour the deployed
// apply_vendor_rules RPC implements (a bare `ILIKE '%' || match_pattern || '%'`)
// — it is also what every live rule row uses and what the inline "Create Rule?"
// popup on /expense-coding writes. It was missing from this list, so editing
// any real rule opened the Select with no value shown and silently rewrote the
// type on save. It is now the first entry and the default for new rules.
const MATCH_TYPES = [
  { value: "contains", label: "Contains (what the importer uses)" },
  { value: "substring", label: "Substring (word boundary)" },
  { value: "exact", label: "Exact" },
  { value: "regex", label: "Regex" },
];

const ANY = "__any__";

const EMPTY_FORM = {
  match_pattern: "",
  match_type: DEFAULT_MATCH_TYPE,
  category_id: "",
  vendor_id: "",
  facility_id: "",
  priority: 0,
  active: true,
  notes: "",
  split_by_census: false,
};

export default function VendorRulesPage() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedLlc, setSelectedLlc] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [filterGlobal, setFilterGlobal] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list(),
  });

  // Functional role check — gates the admin Seed Data Cleanup tool to App Manager only.
  // Pattern matches src/components/PayrollAccessGuard.jsx.
  const { data: functionalRole = null } = useQuery({
    queryKey: ["my-functional-role"],
    queryFn: async () => {
      const me = await base44.auth.me();
      if (!me?.email) return null;
      const assignments = await base44.entities.FunctionalAssignment.filter({ user_email: me.email });
      return assignments?.[0]?.assigned_role || null;
    },
  });
  const isAppManager = functionalRole === "app_manager";

  const { data: rules = [] } = useQuery({
    queryKey: ["vendor-rules", selectedLlc, filterGlobal],
    queryFn: async () => {
      // Fetch all rules and partition client-side. We deliberately avoid the
      // $exists operator: a "global" rule may store llc_id as SQL NULL *or* an
      // empty string, and treating both as global is the only reliable way to
      // surface them. `!r.llc_id` covers null, undefined, and "".
      const all = await listAll("VendorRule", "-created_date");
      if (filterGlobal) return all.filter(r => !r.llc_id);
      return selectedLlc ? all.filter(r => r.llc_id === selectedLlc) : [];
    },
    enabled: !!selectedLlc || filterGlobal,
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => listAll("ExpenseCategory", "code"),
  });

  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors"],
    queryFn: () => listAll("Vendor", "-created_date"),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const categoryById = React.useMemo(
    () => Object.fromEntries(categories.map(c => [c.id, c])),
    [categories]
  );
  const vendorById = React.useMemo(
    () => Object.fromEntries(vendors.map(v => [v.id, v])),
    [vendors]
  );
  const facilityById = React.useMemo(
    () => Object.fromEntries(facilities.map(f => [f.id, f])),
    [facilities]
  );
  const llcByCode = React.useMemo(
    () => Object.fromEntries(llcs.map(l => [l.llc_id || l.id, l])),
    [llcs]
  );

  // Active categories only, sorted by numeric code — for the form Select.
  const activeCategories = React.useMemo(
    () =>
      categories
        .filter(c => c.active !== false)
        .sort((a, b) => (a.code || 0) - (b.code || 0)),
    [categories]
  );

  const categoryLabel = (id) => {
    const c = categoryById[id];
    if (!c) return id || "—";
    return `${c.code} - ${c.name}`;
  };

  const [formData, setFormData] = useState(EMPTY_FORM);

  const resetForm = () => {
    setFormData(EMPTY_FORM);
    setEditingId(null);
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!formData.match_pattern.trim()) throw new Error("Match pattern is required.");
      if (!formData.category_id) throw new Error("Expense category is required.");
      if (formData.match_type === "regex") {
        try {
          new RegExp(formData.match_pattern);
        } catch {
          throw new Error("Match pattern is not a valid regular expression.");
        }
      }
      const priorityNum = Number(formData.priority);
      if (!Number.isFinite(priorityNum)) throw new Error("Priority must be a number.");

      const payload = {
        match_pattern: formData.match_pattern.trim(),
        match_type: formData.match_type || DEFAULT_MATCH_TYPE,
        category_id: formData.category_id,
        vendor_id: formData.vendor_id || null,
        // A rule that splits by census never resolves a single facility — the
        // RPC computes each home's facility_id from that month's census.
        facility_id: formData.split_by_census ? null : (formData.facility_id || null),
        priority: priorityNum,
        active: formData.active,
        notes: formData.notes || null,
        split_by_census: !!formData.split_by_census,
      };

      if (!filterGlobal) {
        payload.llc_id = selectedLlc;
      }

      if (editingId) {
        await base44.entities.VendorRule.update(editingId, payload);
      } else {
        await base44.entities.VendorRule.create(payload);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["vendor-rules"] });
      toast({ title: editingId ? "Updated" : "Created", description: "Vendor rule saved" });
      setShowModal(false);
      resetForm();
    },
    // uq_vendor_rule_pattern is a partial UNIQUE index on
    // (lower(btrim(match_pattern)), match_type) WHERE active. Translate its
    // 23505 into plain English instead of leaking the raw constraint text.
    onError: (err) =>
      toast({
        title: "Error",
        description: isDuplicateRuleError(err)
          ? `${DUPLICATE_RULE_MESSAGE} — edit the existing rule instead of adding a second one.`
          : err.message,
        variant: "destructive",
      }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id) => {
      await base44.entities.VendorRule.delete(id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["vendor-rules"] });
      toast({ title: "Deleted" });
      setDeleteTarget(null);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleEdit = (rule) => {
    setFormData({
      match_pattern: rule.match_pattern || "",
      match_type: rule.match_type || DEFAULT_MATCH_TYPE,
      category_id: rule.category_id || "",
      vendor_id: rule.vendor_id || "",
      facility_id: rule.facility_id || "",
      priority: rule.priority ?? 0,
      active: rule.active !== false,
      notes: rule.notes || "",
      split_by_census: !!rule.split_by_census,
    });
    setEditingId(rule.id);
    setShowModal(true);
  };

  return (
    <>
      <PageHeader
        title="Vendor Rules"
        description="Auto-suggest an expense category when a bank transaction matches a vendor pattern"
      >
        <Button
          onClick={() => {
            resetForm();
            setShowModal(true);
          }}
          disabled={!selectedLlc && !filterGlobal}
          className="gap-2"
        >
          <Plus className="w-4 h-4" />
          Add Rule
        </Button>
      </PageHeader>

      <Alert className="mb-6 bg-blue-50 border-blue-200">
        <AlertDescription className="text-blue-800">
          Vendor rules auto-populate the expense category when a bank transaction's vendor name (or description) matches the rule's <strong>match pattern</strong>. The same rule fires on the manual coding screen and the backend importer.
        </AlertDescription>
      </Alert>

      {/* LLC Selector */}
      <Card className="mb-6">
        <CardContent className="pt-6">
          <div className="space-y-4">
            <div>
              <Label>Select LLC or View Global Rules</Label>
              <Select value={filterGlobal ? "global" : selectedLlc} onValueChange={(val) => {
                if (val === "global") {
                  setFilterGlobal(true);
                  setSelectedLlc("");
                } else {
                  setFilterGlobal(false);
                  setSelectedLlc(val);
                }
              }}>
                <SelectTrigger className="mt-2">
                  <SelectValue placeholder="Choose..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="global">Global Rules (all LLCs)</SelectItem>
                  {sortLlcsByLabel(llcs).map(llc => (
                    <SelectItem key={llc.id} value={llc.llc_id || llc.id}>
                      {llcShortName(llc)} — LLC Rules
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {(selectedLlc || filterGlobal) && (
        <Card>
          <CardHeader>
            <CardTitle>
              Vendor Rules ({rules.length})
              {filterGlobal && <Badge className="ml-2">Global</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {rules.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                <AlertCircle className="w-8 h-8 mx-auto mb-2 opacity-30" />
                <p>No vendor rules yet.</p>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Match Pattern</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Vendor</TableHead>
                    <TableHead>Facility</TableHead>
                    <TableHead>LLC</TableHead>
                    <TableHead className="text-center">Priority</TableHead>
                    <TableHead>Active</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rules.map(rule => (
                    <TableRow key={rule.id} className={rule.active === false ? "opacity-60" : ""}>
                      <TableCell className="font-medium">{rule.match_pattern}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs">
                          {rule.match_type || DEFAULT_MATCH_TYPE}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">{categoryLabel(rule.category_id)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {rule.vendor_id ? (vendorById[rule.vendor_id]?.display_name || "—") : "Any"}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {rule.split_by_census ? (
                          <Badge variant="outline" className="text-xs bg-violet-50 text-violet-700 border-violet-200">
                            Split by census
                          </Badge>
                        ) : rule.facility_id ? (facilityById[rule.facility_id]?.name || "—") : "Any"}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {rule.llc_id ? llcShortName(llcByCode[rule.llc_id] || rule.llc_id) : "Global"}
                      </TableCell>
                      <TableCell className="text-center text-sm">{rule.priority ?? 0}</TableCell>
                      <TableCell>
                        <Badge className={rule.active === false ? "bg-gray-100 text-gray-800" : "bg-green-100 text-green-800"}>
                          {rule.active === false ? "Inactive" : "Active"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right space-x-1 whitespace-nowrap">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleEdit(rule)}
                          title="Edit"
                        >
                          <Pencil className="w-4 h-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => setDeleteTarget(rule)}
                          className="text-red-600 hover:text-red-700"
                          title="Delete"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Modal */}
      <Dialog open={showModal} onOpenChange={setShowModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit" : "Add"} Vendor Rule</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <Label>Match Pattern *</Label>
              <Input
                value={formData.match_pattern}
                onChange={e => setFormData({ ...formData, match_pattern: e.target.value })}
                placeholder="e.g. PG&E, COSTCO, CITY OF SAC WATER"
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Tested against the transaction's vendor name or description. For <strong>Substring</strong>, use a <strong>distinctive phrase</strong> (e.g. <code>CITY OF SAC WATER</code>, not just <code>WATER</code>) — short or generic patterns can match other vendors by accident.
              </p>
            </div>

            <div>
              <Label>Match Type</Label>
              <Select
                value={formData.match_type}
                onValueChange={v => setFormData({ ...formData, match_type: v })}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MATCH_TYPES.map(t => (
                    <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Expense Category *</Label>
              <Select
                value={formData.category_id}
                onValueChange={id => setFormData({ ...formData, category_id: id })}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="Select..." />
                </SelectTrigger>
                <SelectContent>
                  {activeCategories.map(c => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.code} - {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Vendor (optional)</Label>
              <Select
                value={formData.vendor_id || ANY}
                onValueChange={v => setFormData({ ...formData, vendor_id: v === ANY ? "" : v })}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="Any" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>Any</SelectItem>
                  {vendors.map(v => (
                    <SelectItem key={v.id} value={v.id}>
                      {v.display_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-between rounded-md border border-violet-200 bg-violet-50 p-3">
              <div>
                <Label>Split across homes by census</Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  For recurring vendors that can't be tied to one home (e.g. Walmart) — each future match is
                  split across this LLC's homes in proportion to resident census that month, instead of
                  resolving a single facility.
                </p>
              </div>
              <Switch
                checked={formData.split_by_census}
                onCheckedChange={v => setFormData({ ...formData, split_by_census: v, facility_id: v ? "" : formData.facility_id })}
              />
            </div>

            <div>
              <Label>Facility (optional)</Label>
              <Select
                value={formData.facility_id || ANY}
                disabled={formData.split_by_census}
                onValueChange={v => setFormData({ ...formData, facility_id: v === ANY ? "" : v })}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder={formData.split_by_census ? "N/A — split by census" : "Any"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>Any</SelectItem>
                  {facilities.map(f => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Priority</Label>
              <Input
                type="number"
                step={1}
                value={formData.priority}
                onChange={e => setFormData({ ...formData, priority: e.target.value })}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Higher-priority rules win when more than one pattern matches. Default 0.
              </p>
            </div>

            <div className="flex items-center justify-between">
              <Label>Active</Label>
              <Switch
                checked={formData.active}
                onCheckedChange={v => setFormData({ ...formData, active: v })}
              />
            </div>

            <div>
              <Label>Notes</Label>
              <textarea
                value={formData.notes}
                onChange={e => setFormData({ ...formData, notes: e.target.value })}
                placeholder="Optional notes..."
                className="w-full h-16 border rounded-md p-2 text-sm mt-1"
              />
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setShowModal(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
                {editingId ? "Update" : "Create"}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete confirm */}
      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={open => { if (!open) setDeleteTarget(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete vendor rule?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && (
                <>This permanently deletes the rule <strong>{deleteTarget.match_pattern}</strong> → <strong>{categoryLabel(deleteTarget.category_id)}</strong>. This cannot be undone.</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
              disabled={deleteMutation.isPending}
              className="bg-red-600 hover:bg-red-700"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {isAppManager && <VendorRuleCleanupTool />}
    </>
  );
}
