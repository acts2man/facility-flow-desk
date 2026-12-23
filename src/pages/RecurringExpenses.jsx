import { filterAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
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
import { Calendar, Plus, Pencil, Trash2, AlertCircle, Pause, Play } from "lucide-react";
import { format } from "date-fns";

export default function RecurringExpenses() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedLlc, setSelectedLlc] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [timeRange, setTimeRange] = useState("30");

  // Fetch all LLCs
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list(),
  });

  // Fetch recurring expenses for selected LLC
  const { data: expenses = [] } = useQuery({
    queryKey: ["recurring-expenses", selectedLlc],
    queryFn: () => selectedLlc ? base44.entities.RecurringExpense.filter({ llc_id: selectedLlc }) : Promise.resolve([]),
    enabled: !!selectedLlc,
  });

  // Fetch facilities for dropdown
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", selectedLlc],
    queryFn: () => selectedLlc ? base44.entities.Facility.filter({ llc_id: selectedLlc }) : Promise.resolve([]),
    enabled: !!selectedLlc,
  });

  // Fetch COA codes
  const { data: coaCodes = [] } = useQuery({
    queryKey: ["coa-codes", selectedLlc],
    // The chart of accounts (expense_category) is shared by every company: it has no llc_id column.
    queryFn: () => filterAll("ChartOfAccounts", { active: true }, "code"),
    enabled: !!selectedLlc,
  });

  // Form state
  const [formData, setFormData] = useState({
    description: "",
    amount: "",
    gl_code: "",
    frequency: "monthly",
    day_of_month: "1",
    next_due_date: format(new Date(), "yyyy-MM-dd"),
    facility_id: "",
    vendor_name: "",
    payment_method: "ACH",
    bank_account_id: "",
    amount_variable: false,
    notes: "",
  });

  const resetForm = () => {
    setFormData({
      description: "",
      amount: "",
      gl_code: "",
      frequency: "monthly",
      day_of_month: "1",
      next_due_date: format(new Date(), "yyyy-MM-dd"),
      facility_id: "",
      vendor_name: "",
      payment_method: "ACH",
      bank_account_id: "",
      amount_variable: false,
      notes: "",
    });
    setEditingId(null);
  };

  // Calculate upcoming due dates
  const upcomingExpenses = useMemo(() => {
    const days = parseInt(timeRange);
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + days);

    return expenses
      .filter(e => e.active && new Date(e.next_due_date) <= futureDate)
      .sort((a, b) => new Date(a.next_due_date) - new Date(b.next_due_date));
  }, [expenses, timeRange]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        llc_id: selectedLlc,
        description: formData.description,
        amount: parseFloat(formData.amount),
        gl_code: formData.gl_code,
        frequency: formData.frequency,
        day_of_month: parseInt(formData.day_of_month),
        next_due_date: formData.next_due_date,
        facility_id: formData.facility_id || null,
        vendor_name: formData.vendor_name || null,
        payment_method: formData.payment_method,
        bank_account_id: formData.bank_account_id || null,
        amount_variable: formData.amount_variable,
        notes: formData.notes || null,
        active: true,
      };

      if (editingId) {
        await base44.entities.RecurringExpense.update(editingId, payload);
      } else {
        await base44.entities.RecurringExpense.create(payload);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["recurring-expenses", selectedLlc] });
      toast({ title: editingId ? "Updated" : "Created", description: "Recurring expense saved" });
      setShowModal(false);
      resetForm();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const toggleMutation = useMutation({
    mutationFn: async (id, active) => {
      await base44.entities.RecurringExpense.update(id, { active: !active });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["recurring-expenses", selectedLlc] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id) => {
      await base44.entities.RecurringExpense.delete(id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["recurring-expenses", selectedLlc] });
      toast({ title: "Deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleEdit = (expense) => {
    setFormData({
      description: expense.description,
      amount: expense.amount.toString(),
      gl_code: expense.gl_code,
      frequency: expense.frequency,
      day_of_month: expense.day_of_month.toString(),
      next_due_date: expense.next_due_date,
      facility_id: expense.facility_id || "",
      vendor_name: expense.vendor_name || "",
      payment_method: expense.payment_method || "ACH",
      bank_account_id: expense.bank_account_id || "",
      amount_variable: expense.amount_variable || false,
      notes: expense.notes || "",
    });
    setEditingId(expense.id);
    setShowModal(true);
  };

  const getFacilityName = (facilityId) => {
    return facilities.find(f => f.id === facilityId)?.name || "—";
  };

  const getGLCodeLabel = (code) => {
    const coa = coaCodes.find(c => c.code === code);
    return coa ? `${code} — ${coa.name}` : code;
  };

  return (
    <>
      <PageHeader
        title="Recurring Expenses"
        description="Manage recurring bills and payments"
      >
        <Button
          onClick={() => {
            resetForm();
            setShowModal(true);
          }}
          disabled={!selectedLlc}
          className="gap-2"
        >
          <Plus className="w-4 h-4" />
          Add Recurring Expense
        </Button>
      </PageHeader>

      <Alert className="mb-6 bg-blue-50 border-blue-200">
        <AlertDescription className="text-blue-800">
          Set up recurring expenses that will auto-generate ledger entries on their due dates.
        </AlertDescription>
      </Alert>

      {/* LLC Selector */}
      <Card className="mb-6">
        <CardContent className="pt-6">
          <label className="text-sm font-medium">Select LLC</label>
          <Select value={selectedLlc} onValueChange={setSelectedLlc}>
            <SelectTrigger className="mt-2">
              <SelectValue placeholder="Choose an LLC..." />
            </SelectTrigger>
            <SelectContent>
              {sortLlcsByLabel(llcs).map(llc => (
                <SelectItem key={llc.id} value={llc.llc_id || llc.id}>
                  {llcShortName(llc)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {selectedLlc && (
        <>
          {/* Upcoming Expenses Preview */}
          <Card className="mb-6">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Calendar className="w-5 h-5 text-muted-foreground" />
                  <CardTitle>Upcoming Due</CardTitle>
                </div>
                <Select value={timeRange} onValueChange={setTimeRange}>
                  <SelectTrigger className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="30">Next 30 days</SelectItem>
                    <SelectItem value="60">Next 60 days</SelectItem>
                    <SelectItem value="90">Next 90 days</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </CardHeader>
            <CardContent>
              {upcomingExpenses.length === 0 ? (
                <p className="text-sm text-muted-foreground">No expenses due in this period</p>
              ) : (
                <div className="space-y-2">
                  {upcomingExpenses.map(exp => (
                    <div key={exp.id} className="flex items-center justify-between p-2 bg-muted/30 rounded border-l-2 border-primary">
                      <div className="text-sm flex-1">
                        <p className="font-medium">{exp.description}</p>
                        <p className="text-xs text-muted-foreground">{format(new Date(exp.next_due_date), "EEE, MMM d")}</p>
                      </div>
                      <p className="font-semibold text-right">${exp.amount.toFixed(2)}</p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* All Recurring Expenses */}
          <Card>
            <CardHeader>
              <CardTitle>All Recurring Expenses ({expenses.length})</CardTitle>
            </CardHeader>
            <CardContent>
              {expenses.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <AlertCircle className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <p>No recurring expenses yet. Create one to get started.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {expenses.map(exp => (
                    <div key={exp.id} className={`p-4 border rounded-lg ${!exp.active ? "opacity-50 bg-muted/20" : ""}`}>
                      <div className="flex items-start justify-between mb-2">
                        <div className="flex-1">
                          <h4 className="font-semibold">{exp.description}</h4>
                          <div className="flex gap-2 flex-wrap mt-1">
                            <Badge variant="outline" className="text-xs">
                              {exp.frequency.charAt(0).toUpperCase() + exp.frequency.slice(1)} on {exp.day_of_month}
                            </Badge>
                            {exp.facility_id && (
                              <Badge variant="outline" className="text-xs">
                                {getFacilityName(exp.facility_id)}
                              </Badge>
                            )}
                            {exp.amount_variable && (
                              <Badge className="text-xs bg-amber-100 text-amber-800">Variable Amount</Badge>
                            )}
                            {!exp.active && (
                              <Badge className="text-xs bg-gray-100 text-gray-800">Paused</Badge>
                            )}
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-lg font-bold">${exp.amount.toFixed(2)}</p>
                          <p className="text-xs text-muted-foreground">
                            Next: {format(new Date(exp.next_due_date), "MMM d, yyyy")}
                          </p>
                        </div>
                      </div>

                      <div className="text-sm text-muted-foreground mb-3 space-y-1">
                        <p>GL Code: <span className="font-mono">{getGLCodeLabel(exp.gl_code)}</span></p>
                        {exp.vendor_name && <p>Vendor: {exp.vendor_name}</p>}
                        {exp.notes && <p>Notes: {exp.notes}</p>}
                      </div>

                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => toggleMutation.mutate(exp.id, exp.active)}
                          className="gap-1.5 flex-1"
                        >
                          {exp.active ? (
                            <><Pause className="w-3.5 h-3.5" />Pause</>
                          ) : (
                            <><Play className="w-3.5 h-3.5" />Resume</>
                          )}
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => handleEdit(exp)} className="gap-1.5">
                          <Pencil className="w-3.5 h-3.5" />Edit
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => deleteMutation.mutate(exp.id)}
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
        </>
      )}

      {/* Modal */}
      <Dialog open={showModal} onOpenChange={setShowModal}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit" : "Add"} Recurring Expense</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <Label>Description *</Label>
              <Input
                value={formData.description}
                onChange={e => setFormData({ ...formData, description: e.target.value })}
                placeholder="e.g. Golden Heritage #13 — Rent"
                className="mt-1"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Amount *</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={formData.amount}
                  onChange={e => setFormData({ ...formData, amount: e.target.value })}
                  placeholder="0.00"
                  className="mt-1"
                />
              </div>
              <div>
                <Label>GL Code *</Label>
                <Select value={formData.gl_code} onValueChange={code => setFormData({ ...formData, gl_code: code })}>
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder="Select..." />
                  </SelectTrigger>
                  <SelectContent>
                    {coaCodes.map(coa => (
                      <SelectItem key={coa.id} value={coa.code}>
                        {coa.code} — {coa.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div>
                <Label>Frequency *</Label>
                <Select value={formData.frequency} onValueChange={freq => setFormData({ ...formData, frequency: freq })}>
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="monthly">Monthly</SelectItem>
                    <SelectItem value="quarterly">Quarterly</SelectItem>
                    <SelectItem value="annual">Annual</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Day of Month *</Label>
                <Input
                  type="number"
                  min="1"
                  max="31"
                  value={formData.day_of_month}
                  onChange={e => setFormData({ ...formData, day_of_month: e.target.value })}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Next Due Date *</Label>
                <Input
                  type="date"
                  value={formData.next_due_date}
                  onChange={e => setFormData({ ...formData, next_due_date: e.target.value })}
                  className="mt-1"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Facility (optional)</Label>
                <Select value={formData.facility_id} onValueChange={id => setFormData({ ...formData, facility_id: id })}>
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder="All facilities..." />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={null}>All facilities</SelectItem>
                    {facilities.map(f => (
                      <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Vendor Name</Label>
                <Input
                  value={formData.vendor_name}
                  onChange={e => setFormData({ ...formData, vendor_name: e.target.value })}
                  placeholder="e.g. Landlord, PG&E"
                  className="mt-1"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Payment Method</Label>
                <Select value={formData.payment_method} onValueChange={m => setFormData({ ...formData, payment_method: m })}>
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ACH">ACH</SelectItem>
                    <SelectItem value="Check">Check</SelectItem>
                    <SelectItem value="Auto-pay">Auto-pay</SelectItem>
                    <SelectItem value="Manual">Manual</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formData.amount_variable}
                    onChange={e => setFormData({ ...formData, amount_variable: e.target.checked })}
                    className="w-4 h-4 rounded"
                  />
                  Variable Amount
                </Label>
                <p className="text-xs text-muted-foreground mt-1">Requires confirmation before posting</p>
              </div>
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
    </>
  );
}