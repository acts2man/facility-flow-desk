import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertCircle, Lock, Unlock, Sparkles } from "lucide-react";
import { nextLlcCode, validateLlcCode, isUniqueAmongLlcs } from "@/lib/llcIdGenerator";

export default function LLCEditDialog({ open, onOpenChange, llc, onSuccess }) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [allLlcs, setAllLlcs] = useState([]);

  // Mode A vs Mode B: the field is editable by default when the original
  // llc_id is null/empty (Mode A — fill in). When the original is populated
  // (Mode B — rename), the field is read-only until the admin explicitly
  // unlocks it via the "Change Code (Advanced)" toggle. Actual Mode B
  // execution is not implemented in this PR (see FU-20); attempting it
  // surfaces a clean error on save rather than partially writing.
  const originalLlcId = llc?.llc_id || "";
  const isFillInMode = !originalLlcId;

  const [llcIdValue, setLlcIdValue] = useState(originalLlcId);
  const [advancedUnlocked, setAdvancedUnlocked] = useState(false);

  const [formData, setFormData] = useState({
    legal_name: llc?.name || "",
    dba_name: llc?.dba_name || "",
    ein: llc?.ein || "",
    license_number: llc?.ccld || "",
    remit_to_name: llc?.remit_to_name || "",
    remit_to_address: llc?.remit_to_address || "",
    remit_instructions: llc?.remit_instructions || "",
    change_notes: "",
    pending_license_change: llc?.pending_license_change || false,
  });

  // Re-initialize form when LLC changes
  useEffect(() => {
    if (llc) {
      setFormData({
        legal_name: llc.name || "",
        dba_name: llc.dba_name || "",
        ein: llc.ein || "",
        license_number: llc.ccld || "",
        remit_to_name: llc.remit_to_name || "",
        remit_to_address: llc.remit_to_address || "",
        remit_instructions: llc.remit_instructions || "",
        change_notes: "",
        pending_license_change: llc.pending_license_change || false,
      });
      setLlcIdValue(llc.llc_id || "");
      setAdvancedUnlocked(false);
    }
  }, [llc?.id]);

  // Load all LLCs (for uniqueness check + Suggest button) and audit logs when opened.
  useEffect(() => {
    if (open && llc) {
      loadAuditLogs();
      loadAllLlcs();
    }
  }, [open, llc?.id]);

  const loadAuditLogs = async () => {
    setLoadingAudit(true);
    try {
      const logs = await base44.entities.LLCAuditLog.filter({ llc_id: llc.llc_id }, "-changed_at", 100);
      setAuditLogs(logs || []);
    } catch (err) {
      console.error("Error loading audit logs:", err);
    } finally {
      setLoadingAudit(false);
    }
  };

  const loadAllLlcs = async () => {
    try {
      const list = await listAll("LLC", "");
      setAllLlcs(list || []);
    } catch (err) {
      console.error("Error loading LLCs:", err);
    }
  };

  const suggestedCode = useMemo(() => nextLlcCode(allLlcs), [allLlcs]);

  const llcIdLocked = !isFillInMode && !advancedUnlocked;
  const llcIdChanged = llcIdValue !== originalLlcId;

  const handleSave = async () => {
    setSaving(true);
    try {
      // ── llc_id handling ─────────────────────────────────────────────────
      if (llcIdChanged) {
        // Mode B (rename): not implemented in this PR.
        if (!isFillInMode) {
          toast({
            title: "Renaming an existing LLC code is not implemented",
            description: "See FU-20. The rename requires cross-entity reference cascade and is held until a real business need exists.",
            variant: "destructive",
          });
          setSaving(false);
          return;
        }

        // Mode A (fill in null/empty): validate, check uniqueness in LLC table,
        // write directly via LLC.update. The general updateLLCDetails backend
        // function does not handle llc_id mutations — keeping concerns split.
        const validation = validateLlcCode(llcIdValue);
        if (!validation.ok) {
          toast({ title: "Invalid LLC code", description: validation.reason, variant: "destructive" });
          setSaving(false);
          return;
        }
        const uniqueness = isUniqueAmongLlcs(llcIdValue, allLlcs, llc.id);
        if (!uniqueness.ok) {
          toast({ title: "Code already in use", description: uniqueness.reason, variant: "destructive" });
          setSaving(false);
          return;
        }

        try {
          await base44.entities.LLC.update(llc.id, { llc_id: llcIdValue });
          toast({ title: "LLC code assigned", description: `Set to ${llcIdValue}.` });
        } catch (err) {
          toast({ title: "Failed to assign LLC code", description: err.message, variant: "destructive" });
          setSaving(false);
          return;
        }
      }

      // ── Remit-to block ────────────────────────────────────────────────
      // Written directly via LLC.update, the same escape hatch the llc_id
      // fill-in above uses: updateLLCDetails only carries legal_name / ein /
      // license_number, so these columns have no path through it. Only written
      // when something actually changed.
      // dba_name rides the same direct-write escape hatch: updateLLCDetails only
      // carries legal_name / ein / license_number, so these columns have no path
      // through it. A blank DBA is written as NULL. Only changed fields are sent.
      const directPatch = {};
      for (const f of ["dba_name", "remit_to_name", "remit_to_address", "remit_instructions"]) {
        if (formData[f] !== (llc[f] || "")) directPatch[f] = formData[f]?.trim ? (formData[f].trim() || null) : (formData[f] || null);
      }
      if (Object.keys(directPatch).length > 0) {
        try {
          await base44.entities.LLC.update(llc.id, directPatch);
        } catch (err) {
          toast({ title: "Failed to save entity details", description: err.message, variant: "destructive" });
          setSaving(false);
          return;
        }
      }

      // ── Other fields go through the existing audit-logged backend ──────
      const res = await base44.functions.invoke("updateLLCDetails", {
        llc_id: llcIdValue || llc.llc_id || null,
        record_id: llc.id,
        legal_name: formData.legal_name,
        ein: formData.ein,
        license_number: formData.license_number,
        pending_license_change: formData.pending_license_change,
        change_notes: formData.change_notes,
        // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
        effective_date: new Date().toISOString().split("T")[0],
      });

      if (res?.data?.success) {
        toast({
          title: "LLC updated",
          description: `Created ${res.data.audit_entries_created} audit log entries.`,
        });
        await loadAuditLogs();
        await loadAllLlcs();
        onSuccess?.();
        onOpenChange(false);
      } else {
        toast({
          title: "Update failed",
          description: res?.data?.error || "Unknown error",
          variant: "destructive",
        });
      }
    } catch (err) {
      toast({
        title: "Error saving changes",
        description: err.message,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit LLC — {llc?.name}</DialogTitle>
          <DialogDescription>LLC ID: {llc?.llc_id || <span className="text-amber-700">(none — assign below)</span>}</DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="details" className="w-full">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="details">Edit Details</TabsTrigger>
            <TabsTrigger value="history">Change History</TabsTrigger>
          </TabsList>

          {/* DETAILS TAB */}
          <TabsContent value="details" className="space-y-4">
            {/* LLC ID — Mode A editable, Mode B locked-by-default */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-sm font-medium">
                  LLC Code <span className="text-xs text-muted-foreground">(canonical key for finance)</span>
                </label>
                {!isFillInMode && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-xs gap-1 h-7"
                    onClick={() => setAdvancedUnlocked(v => !v)}
                  >
                    {llcIdLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                    {llcIdLocked ? "Change Code (Advanced)" : "Lock"}
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  value={llcIdValue}
                  onChange={(e) => setLlcIdValue(e.target.value)}
                  placeholder={suggestedCode}
                  className="mt-1 font-mono"
                  disabled={llcIdLocked}
                />
                {isFillInMode && (
                  <Button
                    type="button"
                    variant="outline"
                    className="mt-1 gap-1"
                    onClick={() => setLlcIdValue(suggestedCode)}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Suggest
                  </Button>
                )}
              </div>
              {isFillInMode && (
                <p className="text-xs text-muted-foreground mt-1">
                  This LLC has no canonical code. Click <strong>Suggest</strong> to fill in the next available value
                  (<span className="font-mono">{suggestedCode}</span>) or type your own using the pattern <span className="font-mono">LLC-NNNN</span>.
                </p>
              )}
              {!isFillInMode && !llcIdLocked && (
                <Alert className="mt-2 bg-amber-50 border-amber-200">
                  <AlertDescription className="text-xs text-amber-900">
                    <strong>Renaming an existing LLC code will break every reference</strong> to it
                    (BankAccount, Facility, BankTransaction, CardHolder, AccountingInvoice, RecurringExpense).
                    The cascade machinery is not implemented in this build — saving with a changed code will return an
                    error rather than partially writing. See FU-20.
                  </AlertDescription>
                </Alert>
              )}
            </div>

            <div>
              <label className="text-sm font-medium">Legal Name</label>
              <Input
                value={formData.legal_name}
                onChange={(e) => setFormData({ ...formData, legal_name: e.target.value })}
                placeholder="Official registered legal name"
                className="mt-1"
              />
            </div>

            <div>
              <label className="text-sm font-medium">DBA / Operating Name</label>
              <Input
                value={formData.dba_name}
                onChange={(e) => setFormData({ ...formData, dba_name: e.target.value })}
                placeholder="The name the business is actually known by (e.g. Abundant Peace)"
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Shown across the app in place of the legal name. Invoices, statements and exports still use the legal name. Leave blank if the entity has no DBA.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">FEIN</label>
                <Input
                  value={formData.ein}
                  onChange={(e) => setFormData({ ...formData, ein: e.target.value })}
                  placeholder="XX-XXXXXXX"
                  className="mt-1"
                />
              </div>
              <div>
                <label className="text-sm font-medium">License Number (CCLD)</label>
                <Input
                  value={formData.license_number}
                  onChange={(e) => setFormData({ ...formData, license_number: e.target.value })}
                  placeholder="License number"
                  className="mt-1"
                />
              </div>
            </div>

            {/* Remit-to block — printed on invoice PDFs. Deliberately separate
                from the principal/licensee address, which is a private
                residence for several LLCs and is never used for remit. */}
            <div>
              <label className="text-sm font-medium">Remit-To Name (payee on checks)</label>
              <Input
                value={formData.remit_to_name}
                onChange={(e) => setFormData({ ...formData, remit_to_name: e.target.value })}
                placeholder="Payee name printed on the invoice"
                className="mt-1"
              />
            </div>

            <div>
              <label className="text-sm font-medium">Remit-To Address (where checks are mailed)</label>
              <textarea
                rows={2}
                value={formData.remit_to_address}
                onChange={(e) => setFormData({ ...formData, remit_to_address: e.target.value })}
                placeholder="Mailing address for check payments"
                className="w-full border rounded-md p-2 text-sm mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                This is where payers mail checks. It is separate from the principal/licensee address.
              </p>
            </div>

            <div>
              <label className="text-sm font-medium">Payment Instructions (optional)</label>
              <Input
                value={formData.remit_instructions}
                onChange={(e) => setFormData({ ...formData, remit_instructions: e.target.value })}
                placeholder="e.g. Include invoice number on the memo line"
                className="mt-1"
              />
            </div>

            <div>
              <label className="flex items-center gap-2 text-sm font-medium mt-4">
                <input
                  type="checkbox"
                  checked={formData.pending_license_change}
                  onChange={(e) => setFormData({ ...formData, pending_license_change: e.target.checked })}
                  className="w-4 h-4 rounded"
                />
                Pending License Change
              </label>
              <p className="text-xs text-muted-foreground mt-1">Check if a license renewal or status change is pending</p>
            </div>

            <div>
              <label className="text-sm font-medium">Change Notes (Optional)</label>
              <textarea
                value={formData.change_notes}
                onChange={(e) => setFormData({ ...formData, change_notes: e.target.value })}
                placeholder="Document the reason for this change..."
                className="w-full h-20 border rounded-md p-2 text-sm mt-1"
              />
            </div>

            <div className="flex gap-3 justify-end pt-4">
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={handleSave} disabled={saving}>
                {saving ? "Saving..." : "Save Changes"}
              </Button>
            </div>
          </TabsContent>

          {/* HISTORY TAB */}
          <TabsContent value="history" className="space-y-4">
            {loadingAudit ? (
              <div className="flex justify-center py-8">
                <div className="w-6 h-6 border-2 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
              </div>
            ) : auditLogs.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                <AlertCircle className="w-8 h-8 mx-auto mb-2 opacity-50" />
                No change history yet
              </div>
            ) : (
              <div className="space-y-3">
                {auditLogs.map((log) => (
                  <Card key={log.id} className="bg-muted/30">
                    <CardContent className="pt-4 space-y-2 text-sm">
                      <div className="flex items-center gap-2 justify-between">
                        <Badge variant="outline">{log.change_type}</Badge>
                        <span className="text-xs text-muted-foreground">
                          {new Date(log.changed_at).toLocaleString("en-US", {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-4 py-2">
                        <div>
                          <p className="text-xs text-muted-foreground mb-1">Old Value</p>
                          <p className="font-mono bg-background p-2 rounded border text-xs break-words">
                            {log.old_value || "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground mb-1">New Value</p>
                          <p className="font-mono bg-background p-2 rounded border text-xs break-words">
                            {log.new_value || "—"}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t">
                        <p className="text-xs">
                          <span className="font-medium">Changed by:</span> {log.changed_by || "System"}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Effective: {new Date(log.effective_date).toLocaleDateString()}
                        </p>
                      </div>

                      {log.notes && (
                        <div className="pt-2 border-t">
                          <p className="text-xs">
                            <span className="font-medium">Notes:</span> {log.notes}
                          </p>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
