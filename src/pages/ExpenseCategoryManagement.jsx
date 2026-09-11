import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { Search, Plus, Pencil, Archive, ArchiveRestore } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { canManageExpenseCategories } from "@/lib/permissions";
import { accountTypeOf } from "@/lib/financeUtils";

const GROUPS = ["Operations", "Facility", "Labor", "Admin", "Fixed", "Revenue", "Non-Expense"];

// The expense_category table has no `group` column. The group is a display-only
// label derived from the leading digit of the numeric `code`.
const GROUP_BY_LEADING_DIGIT = {
  "1": "Operations",
  "2": "Facility",
  "3": "Labor",
  "4": "Admin",
  "5": "Fixed",
  "6": "Revenue",
  "9": "Non-Expense",
};

function groupFromCode(code) {
  if (code === null || code === undefined || code === "") return "—";
  return GROUP_BY_LEADING_DIGIT[String(code).trim().charAt(0)] || "—";
}

// account_type IS a persisted column. These are the selectable values.
const ACCOUNT_TYPE_OPTIONS = [
  { value: "expense", label: "Expense" },
  { value: "income", label: "Income (Revenue)" },
  { value: "non_expense", label: "Non-Expense (excluded from reporting)" },
];
const STATUS_OPTIONS = [
  { value: "active", label: "Active", description: "Available for coding" },
  { value: "archived", label: "Archived", description: "Used in history, not for new coding" },
];

function NameSimilarityWarning({ name, existingCategories, editingId }) {
  const similar = existingCategories.filter(c => {
    if (c.id === editingId) return false;
    const existing = c.name?.toLowerCase() || "";
    const current = name.toLowerCase();
    if (!existing || !current) return false;
    // Check if names share significant similarity
    return existing.includes(current) || current.includes(existing) || 
           (existing.split(" ")[0] === current.split(" ")[0]);
  });

  if (similar.length === 0) return null;

  return (
    <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-sm text-amber-700">
      <strong>⚠️ Similar names exist:</strong> {similar.map(s => s.name).join(", ")}
    </div>
  );
}

export default function ExpenseCategoryManagement() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { functionalRole } = useAuth();
  const canManage = canManageExpenseCategories(functionalRole);
  const [searchQuery, setSearchQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingCategory, setEditingCategory] = useState(null);
  const [formData, setFormData] = useState({ code: "", name: "", group: "", account_type: "", active: true, notes: "" });
  const [validationError, setValidationError] = useState("");
  const [archiveTarget, setArchiveTarget] = useState(null);
  const [archiveUsageCount, setArchiveUsageCount] = useState(null);

  const { data: categories = [], isLoading } = useQuery({
    queryKey: ["expense-categories-admin"],
    queryFn: () => listAll("ExpenseCategory", "code"),
  });

  const { data: allocations = [] } = useQuery({
    queryKey: ["transaction-allocations", "all"],
    queryFn: () => listAll("TransactionAllocation", ""),
  });

  // Track which categories are used in transactions
  const usedCategoryIds = useMemo(() => {
    return new Set(allocations.map(a => a.expense_category_id));
  }, [allocations]);

  const sorted = useMemo(() => {
    return [...categories].sort((a, b) => (a.code || 0) - (b.code || 0));
  }, [categories]);

  const filtered = useMemo(() => {
    const visible = sorted.filter(c => showArchived || c.active !== false);
    if (!searchQuery) return visible;
    const q = searchQuery.toLowerCase();
    return visible.filter(c =>
      c.code?.toString().includes(q) ||
      c.name?.toLowerCase().includes(q) ||
      groupFromCode(c.code).toLowerCase().includes(q)
    );
  }, [sorted, searchQuery, showArchived]);

  const validateForm = () => {
    setValidationError("");

    if (!formData.code === "" || formData.code === undefined) {
      setValidationError("Code is required");
      return false;
    }

    const codeNum = parseInt(formData.code);
    if (isNaN(codeNum) || codeNum < 0) {
      setValidationError("Code must be a positive number");
      return false;
    }

    if (!formData.name?.trim()) {
      setValidationError("Name is required");
      return false;
    }

    if (!formData.group) {
      setValidationError("Group is required");
      return false;
    }

    // Check code uniqueness
    const codeExists = categories.some(c =>
      c.id !== editingCategory?.id &&
      c.code === codeNum
    );
    if (codeExists) {
      setValidationError("Code already exists");
      return false;
    }

    // Check name uniqueness
    const nameExists = categories.some(c =>
      c.id !== editingCategory?.id &&
      c.name?.toLowerCase() === formData.name.toLowerCase()
    );
    if (nameExists) {
      setValidationError("This name already exists");
      return false;
    }

    return true;
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!validateForm()) throw new Error(validationError);

      const data = {
        code: parseInt(formData.code),
        name: formData.name.trim(),
        // account_type is a real persisted column and the canonical classifier
        // signal (see accountTypeOf). Fall back to the code-prefix default if
        // the user left it blank so 6xx → income / 9xx → non_expense.
        account_type: formData.account_type || accountTypeOf({ code: formData.code }),
        active: formData.active,
        notes: formData.notes.trim(),
      };

      if (editingCategory) {
        await base44.entities.ExpenseCategory.update(editingCategory.id, data);
      } else {
        await base44.entities.ExpenseCategory.create(data);
      }
    },
    onSuccess: () => {
      toast({
        title: editingCategory ? "Category updated" : "Category created",
      });
      qc.invalidateQueries({ queryKey: ["expense-categories-admin"] });
      qc.invalidateQueries({ queryKey: ["expense-categories"] });
      setShowFormModal(false);
      resetForm();
    },
    onError: (err) => {
      toast({
        title: "Error",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  const statusMutation = useMutation({
    mutationFn: async ({ id, active }) => {
      await base44.entities.ExpenseCategory.update(id, { active });
    },
    onSuccess: () => {
      toast({ title: "Category updated" });
      qc.invalidateQueries({ queryKey: ["expense-categories-admin"] });
      qc.invalidateQueries({ queryKey: ["expense-categories"] });
    },
    onError: (err) => {
      toast({
        title: "Error",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  const resetForm = () => {
    setEditingCategory(null);
    setFormData({ code: "", name: "", group: "", account_type: "", active: true, notes: "" });
    setValidationError("");
  };

  const handleOpenForm = (category = null) => {
    if (category) {
      setEditingCategory(category);
      setFormData({
        code: category.code || "",
        name: category.name || "",
        group: category.group || "",
        account_type: category.account_type || "",
        active: category.active !== false,
        notes: category.notes || "",
      });
    } else {
      resetForm();
    }
    setShowFormModal(true);
  };

  const handleOpenFormNew = () => {
    resetForm();
    setShowFormModal(true);
  };

  const handleRequestArchive = async (category) => {
    setArchiveTarget(category);
    setArchiveUsageCount(null);
    try {
      const rows = await base44.entities.TransactionAllocation.filter({ expense_category_id: category.id });
      setArchiveUsageCount(rows.length);
    } catch {
      setArchiveUsageCount(0);
    }
  };

  const handleConfirmArchive = () => {
    if (!archiveTarget) return;
    statusMutation.mutate({ id: archiveTarget.id, active: false });
    setArchiveTarget(null);
    setArchiveUsageCount(null);
  };

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Expense Categories"
        description="Manage categories for transaction coding"
      >
        {canManage && (
          <Button onClick={handleOpenFormNew} className="gap-2">
            <Plus className="w-4 h-4" />
            Add Category
          </Button>
        )}
      </PageHeader>

      <div className="grid gap-4 mb-6">
        <Alert className="bg-blue-50 border-blue-200">
          <AlertDescription className="text-blue-800">
            <strong>Purpose:</strong> Use categories for decision-making and aggregation, not full accounting recreation. Use vendor reporting for transaction detail.
          </AlertDescription>
        </Alert>
        <Alert className="bg-slate-50 border-slate-200">
          <AlertDescription className="text-slate-700">
            <strong>Flexible codes:</strong> No need for sequential numbering. Add codes like 205, 215, 5225 later as needed. <strong>Active</strong> categories appear in coding dropdowns. <strong>Archived</strong> categories remain for historical reporting. <strong>Non-Expense</strong> categories are excluded from expense coding entirely.
          </AlertDescription>
        </Alert>
      </div>

      <Card className="mb-6">
        <CardContent className="pt-6">
          <div className="flex gap-4 items-center">
            <div className="flex-1 relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search by code, name, or group..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Switch
                id="show-archived"
                checked={showArchived}
                onCheckedChange={setShowArchived}
              />
              <label htmlFor="show-archived" className="text-sm text-muted-foreground cursor-pointer whitespace-nowrap">
                Show archived
              </label>
            </div>
          </div>
          <p className="text-sm text-muted-foreground mt-3">
            Showing {filtered.length} of {sorted.filter(c => showArchived || c.active !== false).length} categories
          </p>
        </CardContent>
      </Card>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16">
          <p className="text-lg font-semibold text-foreground mb-2">No Categories</p>
          {canManage && <Button onClick={handleOpenFormNew}>Create First Category</Button>}
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Group</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Notes</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-center">Used</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(category => (
                <TableRow key={category.id}>
                  <TableCell className="font-mono font-semibold text-sm">
                    {category.code}
                  </TableCell>
                  <TableCell className="font-medium">{category.name}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{groupFromCode(category.code)}</TableCell>
                  <TableCell className="text-sm">
                    {(() => {
                      const t = accountTypeOf(category);
                      if (t === "income") return <Badge className="bg-emerald-100 text-emerald-700 text-xs">Income</Badge>;
                      if (t === "non_expense") return <Badge className="bg-gray-100 text-gray-600 text-xs">Non-Expense</Badge>;
                      return <Badge variant="outline" className="text-xs text-muted-foreground">Expense</Badge>;
                    })()}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground max-w-xs truncate">
                    {category.notes || "—"}
                  </TableCell>
                  <TableCell>
                    <Badge
                      className={
                        category.active
                          ? "bg-green-100 text-green-800"
                          : "bg-gray-100 text-gray-800"
                      }
                    >
                      {category.active ? "Active" : "Archived"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-center text-sm">
                    {usedCategoryIds.has(category.id) ? (
                      <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 text-xs">
                        Yes
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground text-xs">—</span>
                    )}
                  </TableCell>
                  <TableCell className="space-x-2">
                    {canManage ? (
                      <>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleOpenForm(category)}
                        >
                          <Pencil className="w-4 h-4" />
                        </Button>
                        {category.active !== false ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleRequestArchive(category)}
                            title="Archive"
                          >
                            <Archive className="w-4 h-4 text-amber-600" />
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => statusMutation.mutate({ id: category.id, active: true })}
                            title="Restore to active"
                          >
                            <ArchiveRestore className="w-4 h-4 text-green-600" />
                          </Button>
                        )}
                      </>
                    ) : (
                      <span className="text-muted-foreground text-xs">—</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={showFormModal} onOpenChange={setShowFormModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingCategory ? "Edit Category" : "Create New Category"}
            </DialogTitle>
            <DialogDescription>
              {editingCategory
                ? "Update the category details"
                : "Add a new expense category"}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {validationError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-md text-sm text-red-700">
                {validationError}
              </div>
            )}

            <div>
              <label className="text-sm font-medium">Code (numeric) *</label>
              <Input
                type="number"
                value={formData.code}
                onChange={e => setFormData({ ...formData, code: e.target.value })}
                placeholder="e.g., 100 (flexible spacing OK)"
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">No need for sequential numbers. Add 205, 215, 5225 later as needed.</p>
            </div>

            <div>
              <label className="text-sm font-medium">Name *</label>
              <Input
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
                placeholder="e.g., Food & Groceries"
                className="mt-1"
              />
              {formData.name && <NameSimilarityWarning name={formData.name} existingCategories={categories} editingId={editingCategory?.id} />}
            </div>

            <div>
              <label className="text-sm font-medium">Group *</label>
              <select
                value={formData.group}
                onChange={e => setFormData({ ...formData, group: e.target.value })}
                className="w-full border rounded-md p-2 text-sm mt-1"
              >
                <option value="">Select group</option>
                {GROUPS.map(g => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-sm font-medium">Account Type *</label>
              <select
                value={formData.account_type || accountTypeOf({ code: formData.code })}
                onChange={e => setFormData({ ...formData, account_type: e.target.value })}
                className="w-full border rounded-md p-2 text-sm mt-1"
              >
                {ACCOUNT_TYPE_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground mt-1">
                Drives all finance reporting. <strong>Income</strong> sums as revenue, <strong>Expense</strong> as cost, <strong>Non-Expense</strong> is excluded from every total. Defaults from the code prefix (6xx → Income, 9xx → Non-Expense) but you can override.
              </p>
            </div>

            <div>
              <label className="text-sm font-medium">Status *</label>
              <select
                value={formData.active ? "active" : "archived"}
                onChange={e => setFormData({ ...formData, active: e.target.value === "active" })}
                className="w-full border rounded-md p-2 text-sm mt-1"
              >
                {STATUS_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground mt-1">Non-Expense categories are identified by group, not status</p>
            </div>

            <div>
              <label className="text-sm font-medium">Notes</label>
              <textarea
                value={formData.notes}
                onChange={e => setFormData({ ...formData, notes: e.target.value })}
                placeholder="Coding guidance and internal notes"
                className="w-full h-16 border rounded-md p-2 text-sm mt-1"
              />
            </div>

            <div className="flex gap-3 justify-end pt-4">
              <Button
                variant="outline"
                onClick={() => {
                  setShowFormModal(false);
                  resetForm();
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isPending}
              >
                {saveMutation.isPending
                  ? "Saving..."
                  : editingCategory
                  ? "Update Category"
                  : "Create Category"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!archiveTarget}
        onOpenChange={open => { if (!open) { setArchiveTarget(null); setArchiveUsageCount(null); } }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Archive "{archiveTarget?.name}"?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {archiveUsageCount === null
                ? "Checking usage…"
                : `${archiveUsageCount} transaction(s) use this category. Archiving keeps history intact but removes it from coding dropdowns.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmArchive}
              disabled={archiveUsageCount === null || statusMutation.isPending}
            >
              Archive
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}