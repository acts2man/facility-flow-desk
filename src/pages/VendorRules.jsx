// Rewritten during Phase 0 A.2 schema-drift cleanup. The previous version of
// this page used the legacy declared schema (vendor_name_pattern,
// suggested_gl_code, suggested_facility_id, confidence) that nothing else in
// the runtime read. The autoCodeTransaction function and the inline
// "Save as Vendor Rule" flow in ExpenseCoding.jsx use the runtime shape:
// { vendor_name, expense_category_id, default_allocation_percentage,
//   is_active, allocation_rules }.
// Aligning the admin form to that shape unblocks Phase 4.1 auto-coding wiring.
// CLAUDE.md §3 rule 3 — llc_id stored here is the canonical custom code.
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { Plus, Pencil, Trash2, AlertCircle } from "lucide-react";
import VendorRuleCleanupTool from "@/components/admin/VendorRuleCleanupTool";

const EMPTY_FORM = {
  vendor_name: "",
  expense_category_id: "",
  default_allocation_percentage: 100,
  is_active: true,
  notes: "",
};

export default function VendorRulesPage() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedLlc, setSelectedLlc] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [filterGlobal, setFilterGlobal] = useState(false);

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
      if (filterGlobal) {
        return await base44.entities.VendorRule.filter({ llc_id: { $exists: false } });
      }
      return selectedLlc
        ? await base44.entities.VendorRule.filter({ llc_id: selectedLlc })
        : [];
    },
    enabled: !!selectedLlc || filterGlobal,
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => base44.entities.ExpenseCategory.list("name", 1000),
  });

  const categoryById = React.useMemo(
    () => Object.fromEntries(categories.map(c => [c.id, c])),
    [categories]
  );

  const [formData, setFormData] = useState(EMPTY_FORM);

  const resetForm = () => {
    setFormData(EMPTY_FORM);
    setEditingId(null);
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const pct = Number(formData.default_allocation_percentage);
      if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
        throw new Error("Default allocation percentage must be between 1 and 100.");
      }
      if (!formData.vendor_name.trim()) throw new Error("Vendor name is required.");
      if (!formData.expense_category_id) throw new Error("Expense category is required.");

      const payload = {
        vendor_name: formData.vendor_name.trim(),
        expense_category_id: formData.expense_category_id,
        default_allocation_percentage: pct,
        is_active: formData.is_active,
        notes: formData.notes || null,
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
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id) => {
      await base44.entities.VendorRule.delete(id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["vendor-rules"] });
      toast({ title: "Deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleEdit = (rule) => {
    setFormData({
      vendor_name: rule.vendor_name || "",
      expense_category_id: rule.expense_category_id || "",
      default_allocation_percentage:
        rule.default_allocation_percentage == null ? 100 : rule.default_allocation_percentage,
      is_active: rule.is_active !== false,
      notes: rule.notes || "",
    });
    setEditingId(rule.id);
    setShowModal(true);
  };

  const renderAllocationLabel = (rule) => {
    if (rule.allocation_rules && rule.allocation_rules.length > 0) {
      const parts = rule.allocation_rules.map(a => {
        const cat = categoryById[a.category_id];
        return `${cat ? cat.name : a.category_id} (${a.percentage}%)`;
      });
      return parts.join(" + ");
    }
    const cat = categoryById[rule.expense_category_id];
    const pct = rule.default_allocation_percentage == null ? 100 : rule.default_allocation_percentage;
    return cat ? `${cat.name} (${pct}%)` : `${rule.expense_category_id} (${pct}%)`;
  };

  return (
    <>
      <PageHeader
        title="Vendor Rules"
        description="Auto-suggest expense category allocations for matching vendors"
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
          Vendor rules auto-populate the expense category and allocation percentage when a bank transaction's vendor name (or description) matches the rule's vendor name (case-insensitive substring).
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
                  {llcs.map(llc => (
                    <SelectItem key={llc.id} value={llc.llc_id || llc.id}>
                      {llc.name} — LLC Rules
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
              <div className="space-y-3">
                {rules.map(rule => (
                  <div key={rule.id} className={`p-4 border rounded-lg ${rule.is_active === false ? "opacity-50 bg-muted/20" : ""}`}>
                    <div className="flex items-start justify-between mb-2">
                      <div>
                        <h4 className="font-semibold">{rule.vendor_name}</h4>
                        <div className="flex gap-2 flex-wrap mt-1">
                          <Badge variant="outline" className="text-xs">
                            {renderAllocationLabel(rule)}
                          </Badge>
                          {rule.allocation_rules && rule.allocation_rules.length > 0 && (
                            <Badge className="text-xs bg-purple-100 text-purple-800">multi-split</Badge>
                          )}
                          {rule.is_active === false && (
                            <Badge className="text-xs bg-gray-100 text-gray-800">Inactive</Badge>
                          )}
                        </div>
                        {rule.times_used > 0 && (
                          <p className="text-xs text-muted-foreground mt-1">Used {rule.times_used} times</p>
                        )}
                      </div>
                    </div>

                    {rule.notes && (
                      <p className="text-sm text-muted-foreground mb-3">{rule.notes}</p>
                    )}

                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleEdit(rule)}
                        className="gap-1.5 flex-1"
                        disabled={rule.allocation_rules && rule.allocation_rules.length > 0}
                        title={rule.allocation_rules && rule.allocation_rules.length > 0
                          ? "Multi-split rules can only be edited via API for now"
                          : ""}
                      >
                        <Pencil className="w-3.5 h-3.5" />Edit
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => deleteMutation.mutate(rule.id)}
                        className="text-red-600 hover:text-red-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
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
              <Label>Vendor Name *</Label>
              <Input
                value={formData.vendor_name}
                onChange={e => setFormData({ ...formData, vendor_name: e.target.value })}
                placeholder="e.g. PG&E, COSTCO, Wells Fargo"
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Matched as a case-insensitive substring of the transaction's vendor name or description. Use a <strong>distinctive phrase</strong> from the bank description (e.g. <code>CITY OF SAC WATER</code>, not just <code>WATER</code>) — short or generic patterns can match other vendors by accident. The same rule fires on both the manual coding screen and the backend importer.
              </p>
            </div>

            <div>
              <Label>Expense Category *</Label>
              <Select
                value={formData.expense_category_id}
                onValueChange={id => setFormData({ ...formData, expense_category_id: id })}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="Select..." />
                </SelectTrigger>
                <SelectContent>
                  {categories.map(c => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Default Allocation Percentage</Label>
              <Input
                type="number"
                min={1}
                max={100}
                step={1}
                value={formData.default_allocation_percentage}
                onChange={e => setFormData({ ...formData, default_allocation_percentage: e.target.value })}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Percentage of the transaction to allocate to this category (1–100). Use 100 for the typical single-category case.
              </p>
            </div>

            <div>
              <Label>Active</Label>
              <select
                value={formData.is_active ? "yes" : "no"}
                onChange={e => setFormData({ ...formData, is_active: e.target.value === "yes" })}
                className="w-full border rounded-md p-2 text-sm mt-1"
              >
                <option value="yes">Active</option>
                <option value="no">Inactive</option>
              </select>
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

      {isAppManager && <VendorRuleCleanupTool />}
    </>
  );
}
