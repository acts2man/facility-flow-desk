/**
 * Operations → Maintenance. facility_maintenance, newest first.
 *
 * Distinct from the older carehome/MaintenanceTab, which lists ComplianceTask
 * rows prefixed "Maintenance:". This is the repair/equipment log with vendor,
 * invoice, warranty and payment detail.
 *
 * WARRANTY: ticking "under warranty" with a warranty length fills
 * warranty_expiration from the completion date. The field stays editable — the
 * moment it is touched by hand the auto-calculation stops overwriting it.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addMonths, format, parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { ChevronDown, ChevronRight, Hammer, Link2, Pencil, Send, X } from "lucide-react";
import {
  createRow, humanize, listMaintenance, listVendorsForPicker, optionList, requestMaintenancePayment, updateRow, vendorLabel,
} from "@/lib/facilityOperationsData";
import { filesFromClipboard, formatFileSize, uploadFacilityDocuments, documentsQueryKey } from "@/lib/facilityDocumentsData";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import {
  CheckboxField, DateField, DetailItem, EmptyState, ErrorState, ListSkeleton, NumberField,
  SelectField, TabHeader, TextAreaField, TextField, ToneBadge, fmtDate, fmtMoney,
  recordAnchorId, text, useFocusedRecord,
} from "@/components/carehome/operations/opsUi";
import { listMaintenanceVendors } from "@/lib/maintenancePayoutsApi";
import { applyVendorPick, categoryOptions, normalizePayMethod, payMethodLabel, payMethodOptions } from "@/lib/maintenancePayouts";

// Prescribed status colours.
const STATUS_TONE = {
  open: "red",
  waiting_vendor: "amber",
  completed: "green",
  under_warranty: "blue",
  preventive_due: "purple",
  cancelled: "grey",
};

const PRIORITY_TONE = { emergency: "red", high: "amber", normal: "grey", low: "grey" };

const BLANK = {
  date_reported: "", date_completed: "", status: "open", priority: "normal", category: "",
  item_equipment: "", problem_reported: "", repair_performed: "", vendor_id: "", vendor_name: "", maint_vendor_id: "",
  technician: "", technician_phone: "", technician_email: "", invoice_number: "",
  invoice_amount: "", under_warranty: false, warranty_months: "", warranty_expiration: "",
  approved_by: "", paid: false, payment_date: "", payment_method: "", pay_reference: "", funding_source: "",
  repeat_issue: false, next_preventive_date: "", notes: "",
};

/** date_completed + warranty_months, or "" when either is missing. */
function computeWarrantyExpiration(dateCompleted, months) {
  const n = parseInt(months, 10);
  if (!dateCompleted || !Number.isFinite(n) || n <= 0) return "";
  try {
    return format(addMonths(parseISO(String(dateCompleted).slice(0, 10)), n), "yyyy-MM-dd");
  } catch {
    return "";
  }
}

/**
 * Save one maintenance record, then upload its files. Shared by the home's log and the Maintenance Payouts page.
 * The record is saved first, so a failed upload never loses it. The two columns added by migration 20261231063700
 * are sent only when filled in, so this keeps working if the screen is live before the migration.
 */
export async function saveMaintenanceRecord({ facilityId, id, values, original = null, invoiceFiles = [], proofFiles = [] }) {
  const clean = { ...values };
  // Blank = left out, unless the saved row had a value: then it is cleared to null (so "None" really clears it).
  for (const k of ["maint_vendor_id", "pay_reference"]) {
    if (String(clean[k] || "").trim()) continue;
    if (id && original && original[k]) clean[k] = null; else delete clean[k];
  }
  let rowId = id;
  if (id) await updateRow("facility_maintenance", id, clean);
  else rowId = (await createRow("facility_maintenance", { ...clean, facility_id: facilityId })).id;
  const failed = [];
  for (const [files, documentType] of [[invoiceFiles, "invoice"], [proofFiles, "payment_proof"]]) {
    if (!files.length) continue;
    try {
      await uploadFacilityDocuments({ facilityId, entityType: "maintenance", entityId: rowId, files, documentType });
    } catch (err) { failed.push(`${documentType === "invoice" ? "invoice" : "payment proof"}: ${err.message}`); }
  }
  if (failed.length) throw new Error(`The record was saved, but these files did not upload (${failed.join("; ")}). Open the row and upload them again.`);
  return rowId;
}

/** Maintenance vendors (CJ the bug guy, Cesar Salas, ...) with how each is paid. Empty if the caller can't read them. */
export function useMaintenanceVendors() {
  return useQuery({
    queryKey: ["maintenance-vendor-pick-list"],
    queryFn: () => listMaintenanceVendors().catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
}

export default function MaintenanceLogTab({ facilityId, focusId = null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [expanded, setExpanded] = useState(() => new Set());
  const [editing, setEditing] = useState(null);

  const queryKey = ["facility-ops", "maintenance", facilityId];
  const { data: rows = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listMaintenance(facilityId),
    enabled: !!facilityId,
  });

  const { data: vendors = [] } = useQuery({
    queryKey: ["facility-ops", "vendor-picker"],
    queryFn: listVendorsForPicker,
    staleTime: 5 * 60 * 1000,
  });
  const vendorById = useMemo(() => new Map(vendors.map(v => [v.id, v])), [vendors]);
  const { data: maintVendors = [] } = useMaintenanceVendors();
  const maintVendorById = useMemo(() => new Map(maintVendors.map(v => [v.id, v])), [maintVendors]);

  const saveMutation = useMutation({
    mutationFn: ({ id, original, values, invoiceFiles = [], proofFiles = [] }) =>
      saveMaintenanceRecord({ facilityId, id, original, values, invoiceFiles, proofFiles }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: documentsQueryKey(facilityId) });
      qc.invalidateQueries({ queryKey: ["maintenance-payout-queue"] });
      setEditing(null);
      toast({ title: vars.id ? "Maintenance record updated" : "Maintenance record added" });
    },
    onError: (err) => {
      qc.invalidateQueries({ queryKey });
      toast({ title: "Save problem", description: err.message, variant: "destructive" });
    },
  });

  const payMutation = useMutation({
    mutationFn: (id) => requestMaintenancePayment(id),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey });
      toast({ title: r.already ? "Accounting already has this one" : "Sent to accounting", description: "A Pay vendor task was added to the accounting task list." });
    },
    onError: (err) => toast({ title: "Could not send to accounting", description: err.message, variant: "destructive" }),
  });

  const toggle = (id) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  useFocusedRecord(focusId, setExpanded);

  const openCount = rows.filter(r => r.status === "open" || r.status === "waiting_vendor").length;

  return (
    <div className="space-y-4">
      <TabHeader
        title="Maintenance"
        description="Repair and equipment log for this home, newest first."
        actionLabel="Log maintenance"
        onAction={() => setEditing({ ...BLANK })}
      >
        {openCount > 0 && <ToneBadge tone="amber">{openCount} open</ToneBadge>}
      </TabHeader>

      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="the maintenance log" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Hammer}
          title="Nothing logged yet"
          description="Record repairs, equipment replacements and preventive maintenance as they happen."
          actionLabel="Log maintenance"
          onAction={() => setEditing({ ...BLANK })}
        />
      ) : (
        <div className="border border-border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground border-b border-border bg-muted/40">
                <th className="w-8" />
                <th className="px-3 py-2 font-medium">Reported</th>
                <th className="px-3 py-2 font-medium">Completed</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Priority</th>
                <th className="px-3 py-2 font-medium">Item / equipment</th>
                <th className="px-3 py-2 font-medium">Vendor</th>
                <th className="px-3 py-2 font-medium">Invoice #</th>
                <th className="px-3 py-2 font-medium text-right">Amount</th>
                <th className="px-3 py-2 font-medium">Warranty</th>
                <th className="px-3 py-2 font-medium">Paid</th>
                <th className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const isOpen = expanded.has(row.id);
                const linkedVendor = row.vendor_id ? vendorById.get(row.vendor_id) : null;
                return (
                  <React.Fragment key={row.id}>
                    <tr
                      id={recordAnchorId(row.id)}
                      className="border-b border-border last:border-0 hover:bg-muted/30 cursor-pointer"
                      onClick={() => toggle(row.id)}
                    >
                      <td className="pl-3 text-muted-foreground">
                        {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{fmtDate(row.date_reported)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{fmtDate(row.date_completed)}</td>
                      <td className="px-3 py-2">
                        <ToneBadge tone={STATUS_TONE[row.status] || "grey"}>{humanize(row.status)}</ToneBadge>
                      </td>
                      <td className="px-3 py-2">
                        {row.priority
                          ? <ToneBadge tone={PRIORITY_TONE[row.priority] || "grey"}>{humanize(row.priority)}</ToneBadge>
                          : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-3 py-2 font-medium">{text(row.item_equipment)}</td>
                      <td className="px-3 py-2">
                        <span className="inline-flex items-center gap-1">
                          {linkedVendor && <Link2 className="w-3 h-3 text-muted-foreground" />}
                          {maintVendorById.get(row.maint_vendor_id)?.name || (linkedVendor ? vendorLabel(linkedVendor) : text(row.vendor_name))}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">{text(row.invoice_number)}</td>
                      <td className="px-3 py-2 text-right">{fmtMoney(row.invoice_amount)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {row.under_warranty ? (
                          <>
                            <ToneBadge tone="blue">Warranty</ToneBadge>
                            {row.warranty_expiration && (
                              <span className="text-xs text-muted-foreground ml-1.5">
                                to {fmtDate(row.warranty_expiration)}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {row.paid
                          ? <ToneBadge tone="green">Paid</ToneBadge>
                          : Number(row.invoice_amount) > 0
                            ? <ToneBadge tone="amber">Not paid yet</ToneBadge>
                            : <ToneBadge tone="grey">No bill yet</ToneBadge>}
                      </td>
                      <td className="px-3 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                        <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit"
                                onClick={() => setEditing(row)}>
                          <Pencil className="w-3.5 h-3.5" />
                        </Button>
                      </td>
                    </tr>

                    {isOpen && (
                      <tr className="bg-muted/20 border-b border-border last:border-0">
                        <td />
                        <td colSpan={11} className="px-3 py-3">
                          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                            <DetailItem label="Problem reported" className="sm:col-span-2">
                              <span className="whitespace-pre-wrap">{text(row.problem_reported)}</span>
                            </DetailItem>
                            <DetailItem label="Repair performed" className="sm:col-span-2">
                              <span className="whitespace-pre-wrap">{text(row.repair_performed)}</span>
                            </DetailItem>
                            <DetailItem label="Technician">{text(row.technician)}</DetailItem>
                            <DetailItem label="Technician phone">{text(row.technician_phone)}</DetailItem>
                            <DetailItem label="Technician email">{text(row.technician_email)}</DetailItem>
                            <DetailItem label="Approved by">{text(row.approved_by)}</DetailItem>
                            <DetailItem label="Payment date">{fmtDate(row.payment_date)}</DetailItem>
                            <DetailItem label={row.paid ? "Paid by" : "Gets paid by"}>{text(payMethodLabel(row.payment_method))}</DetailItem>
                            <DetailItem label="Confirmation / check #">{text(row.pay_reference)}</DetailItem>
                            <DetailItem label="Funding source">{text(row.funding_source)}</DetailItem>
                            <DetailItem label="Type of work">{text(row.category)}</DetailItem>
                            <DetailItem label="Repeat issue">
                              {row.repeat_issue ? <ToneBadge tone="amber">Repeat</ToneBadge> : "No"}
                            </DetailItem>
                            <DetailItem label="Next preventive">{fmtDate(row.next_preventive_date)}</DetailItem>
                            <DetailItem label="Warranty expiration">{fmtDate(row.warranty_expiration)}</DetailItem>
                            <DetailItem label="Notes" className="sm:col-span-2 lg:col-span-4">
                              <span className="whitespace-pre-wrap">{text(row.notes)}</span>
                            </DetailItem>
                            {!row.paid && Number(row.invoice_amount) > 0 && (
                              <div className="sm:col-span-2 lg:col-span-4 flex items-center gap-3 flex-wrap">
                                {row.pay_task_id ? (
                                  <ToneBadge tone="blue">With accounting to pay (task created)</ToneBadge>
                                ) : (
                                  <Button size="sm" variant="outline" disabled={payMutation.isPending}
                                          onClick={() => payMutation.mutate(row.id)}>
                                    <Send className="w-3.5 h-3.5 mr-1" /> Send to accounting to pay
                                  </Button>
                                )}
                                <span className="text-xs text-muted-foreground">
                                  Makes one "Pay vendor" task for the accounting seat. The CRM does not pay anyone.
                                </span>
                              </div>
                            )}
                            <div className="sm:col-span-2 lg:col-span-4">
                              <FacilityDocuments
                                facilityId={facilityId}
                                entityType="maintenance"
                                entityId={row.id}
                                title="Invoices, receipts & warranties"
                              />
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <MaintenanceDialog
        row={editing}
        vendors={vendors}
        maintVendors={maintVendors}
        onClose={() => setEditing(null)}
        onSave={(values, invoiceFiles, proofFiles) => saveMutation.mutate({ id: editing?.id, original: editing, values, invoiceFiles, proofFiles })}
        saving={saveMutation.isPending}
      />
    </div>
  );
}

export function MaintenanceDialog({ row, vendors, maintVendors = [], onClose, onSave, saving, homePicker = null }) {
  const open = !!row;
  const isNew = open && !row.id;
  const [form, setForm] = useState(BLANK);
  const [invoiceFiles, setInvoiceFiles] = useState([]);
  const [proofFiles, setProofFiles] = useState([]);
  // Once the user edits the expiration by hand, the auto-calculation backs off.
  const expirationTouched = useRef(false);

  useEffect(() => {
    if (!open) return;
    setForm({ ...BLANK, ...row, payment_method: normalizePayMethod(row?.payment_method) });
    setInvoiceFiles([]);
    setProofFiles([]);
    expirationTouched.current = !!row?.warranty_expiration;
  }, [open, row]);

  // Auto-fill warranty_expiration from date_completed + warranty_months.
  useEffect(() => {
    if (!open || expirationTouched.current) return;
    if (!form.under_warranty) return;
    const next = computeWarrantyExpiration(form.date_completed, form.warranty_months);
    if (next && next !== form.warranty_expiration) {
      setForm(f => ({ ...f, warranty_expiration: next }));
    }
  }, [open, form.under_warranty, form.date_completed, form.warranty_months, form.warranty_expiration]);

  const set = (field) => (value) => setForm(f => ({ ...f, [field]: value }));
  const setExpiration = (value) => { expirationTouched.current = true; set("warranty_expiration")(value); };

  const vendorOptions = useMemo(
    () => vendors.filter(v => v.is_active !== false).map(v => ({ value: v.id, label: vendorLabel(v) })),
    [vendors],
  );

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isNew ? "Log maintenance" : "Edit maintenance record"}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          {homePicker}
          <DateField label="Date reported" value={form.date_reported} onChange={set("date_reported")} />
          <DateField label="Date completed" value={form.date_completed} onChange={set("date_completed")} />
          <SelectField label="Status" value={form.status} onChange={set("status")}
                       options={optionList("maintenance_status")} />
          <SelectField label="Priority" value={form.priority} onChange={set("priority")}
                       options={optionList("maintenance_priority")} allowEmpty />
          <TextField label="Item / equipment" value={form.item_equipment} onChange={set("item_equipment")} />
          <SelectField label="Type of work" value={form.category} onChange={set("category")}
                       options={categoryOptions(form.category)} allowEmpty placeholder="Pest control, HVAC, appliance…" />

          <TextAreaField label="Problem reported" className="sm:col-span-2" rows={2}
                         value={form.problem_reported} onChange={set("problem_reported")} />
          <TextAreaField label="Repair performed" className="sm:col-span-2" rows={2}
                         value={form.repair_performed} onChange={set("repair_performed")} />

          <SelectField label="Maintenance vendor" value={form.maint_vendor_id || ""}
                       onChange={(id) => setForm(f => applyVendorPick(f, maintVendors.find(v => v.id === id) || null))}
                       options={maintVendors.map(v => ({ value: v.id, label: v.name + (v.specialty ? ` (${v.specialty})` : "") }))}
                       allowEmpty placeholder="Pick, or type a name below"
                       hint={maintVendors.find(v => v.id === form.maint_vendor_id)?.payment_note || undefined} />
          <SelectField label="How this vendor gets paid" value={form.payment_method} onChange={set("payment_method")}
                       options={payMethodOptions(form.payment_method)} allowEmpty placeholder="Zelle, check…" />
          <SelectField label="Vendor record (accounting)" value={form.vendor_id} onChange={set("vendor_id")}
                       options={vendorOptions} allowEmpty placeholder="Not linked" />
          <TextField label="Vendor name (free text)" value={form.vendor_name} onChange={set("vendor_name")} />
          <TextField label="Technician" value={form.technician} onChange={set("technician")} />
          <TextField label="Technician phone" value={form.technician_phone} onChange={set("technician_phone")} />
          <TextField label="Technician email" value={form.technician_email} onChange={set("technician_email")} />
          <TextField label="Approved by" value={form.approved_by} onChange={set("approved_by")} />

          <TextField label="Invoice number" value={form.invoice_number} onChange={set("invoice_number")} />
          <NumberField label="Invoice amount" value={form.invoice_amount} onChange={set("invoice_amount")}
                       hint={!form.paid && Number(form.invoice_amount) > 0 ? "Saved as Not paid yet: it shows on Maintenance Payouts until it is paid." : undefined} />

          <div className="sm:col-span-2 border border-border rounded-md p-3 space-y-3">
            <CheckboxField label="Covered by warranty" checked={form.under_warranty}
                           onChange={set("under_warranty")} />
            {form.under_warranty && (
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField label="Warranty length (months)" step="1" value={form.warranty_months}
                             onChange={set("warranty_months")} />
                <DateField
                  label="Warranty expiration"
                  value={form.warranty_expiration}
                  onChange={setExpiration}
                />
                <p className="text-[11px] text-muted-foreground sm:col-span-2">
                  Calculated from the completion date plus the warranty length. Edit it to override.
                </p>
              </div>
            )}
          </div>

          <div className="sm:col-span-2 border border-border rounded-md p-3 space-y-3">
            <CheckboxField label="Invoice paid" checked={form.paid} onChange={set("paid")} />
            {form.paid && (
              <div className="grid gap-4 sm:grid-cols-3">
                <DateField label="Payment date" value={form.payment_date} onChange={set("payment_date")} />
                <TextField label="Confirmation / check #" value={form.pay_reference} onChange={set("pay_reference")}
                           placeholder="Zelle confirmation or check number" />
                <TextField label="Funding source" value={form.funding_source} onChange={set("funding_source")}
                           placeholder="operating account, owner…" />
              </div>
            )}
          </div>

          <AttachmentBox label="Vendor invoice" files={invoiceFiles} onChange={setInvoiceFiles} />
          <AttachmentBox label="Payment proof (Zelle screenshot or check image)" files={proofFiles} onChange={setProofFiles} />

          <div className="sm:col-span-2">
            <CheckboxField label="Repeat issue" hint="Same fault has come back before."
                           checked={form.repeat_issue} onChange={set("repeat_issue")} />
          </div>
          <DateField label="Next preventive date" value={form.next_preventive_date}
                     onChange={set("next_preventive_date")} />

          <TextAreaField label="Notes" className="sm:col-span-2" value={form.notes} onChange={set("notes")} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => onSave(form, invoiceFiles, proofFiles)} disabled={saving || !form.status}>
            {saving ? "Saving…" : isNew ? "Log maintenance" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A drop zone for pending files. Pick files, or click the box and press Ctrl+V to paste a screenshot. The files are
 * uploaded after the record is saved.
 */
function AttachmentBox({ label, files, onChange }) {
  const add = (incoming) => incoming.length && onChange([...files, ...incoming]);
  return (
    <div
      tabIndex={0}
      className="border border-dashed border-border rounded-md p-3 space-y-2 focus:outline-none focus:ring-2 focus:ring-primary/40"
      onPaste={(e) => {
        const pasted = filesFromClipboard(e);
        if (!pasted.length) return;
        e.preventDefault();
        e.stopPropagation();
        add(pasted);
      }}
    >
      <div className="text-sm font-medium">{label}</div>
      <input type="file" multiple className="text-xs w-full"
             onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = ""; }} />
      <p className="text-[11px] text-muted-foreground">Or click this box and press Ctrl+V to paste a screenshot.</p>
      {files.length > 0 && (
        <ul className="text-xs border border-border rounded-md divide-y divide-border bg-background">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="px-2 py-1 flex items-center justify-between gap-2">
              <span className="truncate">{f.name} <span className="text-muted-foreground">({formatFileSize(f.size)})</span></span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onChange(files.filter((_, j) => j !== i))}>
                <X className="w-3.5 h-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
