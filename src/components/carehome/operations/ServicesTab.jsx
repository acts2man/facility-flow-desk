/**
 * Operations → Services. facility_service_contract, ordered by service_type.
 *
 * `vendor_id` is the real link to the vendor table and wins the display name;
 * `vendor_name` is the free-text fallback for a service company that has no
 * vendor record. (The app has no vendor detail page, so the name renders as
 * text with a "linked" marker rather than a hyperlink.)
 *
 * A contract whose next_due_date falls inside 30 days is highlighted amber, and
 * one already past due is highlighted red.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { ChevronDown, ChevronRight, Link2, Pencil, Trash2, Wrench } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import {
  createRow, deleteRow, humanize, listServiceContracts, listVendorsForPicker, optionList,
  updateRow, vendorLabel,
} from "@/lib/facilityOperationsData";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import {
  ConfirmDialog, DateField, DetailItem, EmptyState, ErrorState, ListSkeleton,
  NumberField, SelectField, TabHeader, TextAreaField, TextField, ToneBadge, daysUntil,
  fmtDate, fmtMoney, recordAnchorId, text, useFocusedRecord,
} from "@/components/carehome/operations/opsUi";

const STATUS_TONE = { active: "green", pending: "amber", inactive: "grey", cancelled: "grey" };

const DUE_SOON_DAYS = 30;

const BLANK = {
  service_type: "landscaping", vendor_id: "", vendor_name: "", contact_name: "",
  contact_phone: "", contact_email: "", frequency: "", rate: "", billing_cycle: "",
  contract_start_date: "", contract_end_date: "", last_service_date: "",
  next_service_date: "", next_due_date: "", required_reason: "", status: "active", notes: "",
};

export default function ServicesTab({ facilityId, focusId = null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();
  const [expanded, setExpanded] = useState(() => new Set());
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const queryKey = ["facility-ops", "services", facilityId];
  const { data: rows = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listServiceContracts(facilityId),
    enabled: !!facilityId,
  });

  const { data: vendors = [] } = useQuery({
    queryKey: ["facility-ops", "vendor-picker"],
    queryFn: listVendorsForPicker,
    staleTime: 5 * 60 * 1000,
  });
  const vendorById = useMemo(() => new Map(vendors.map(v => [v.id, v])), [vendors]);

  const saveMutation = useMutation({
    mutationFn: ({ id, values }) =>
      id
        ? updateRow("facility_service_contract", id, values)
        : createRow("facility_service_contract", { ...values, facility_id: facilityId }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey });
      setEditing(null);
      toast({ title: vars.id ? "Service contract updated" : "Service contract added" });
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => deleteRow("facility_service_contract", id),
    onSuccess: () => { qc.invalidateQueries({ queryKey }); setDeleting(null); toast({ title: "Service contract deleted" }); },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const toggle = (id) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  useFocusedRecord(focusId, setExpanded);

  const dueSoonCount = rows.filter(r => {
    const d = daysUntil(r.next_due_date, today);
    return d !== null && d <= DUE_SOON_DAYS;
  }).length;

  return (
    <div className="space-y-4">
      <TabHeader
        title="Services"
        description="Recurring vendor services — landscaping, pest control, fire alarm monitoring and the rest."
        actionLabel="Add service"
        onAction={() => setEditing({ ...BLANK })}
      >
        {dueSoonCount > 0 && (
          <ToneBadge tone="amber">{dueSoonCount} due within {DUE_SOON_DAYS} days</ToneBadge>
        )}
      </TabHeader>

      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="service contracts" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Wrench}
          title="No service contracts yet"
          description="Add the recurring services this home depends on and when each is next due."
          actionLabel="Add service"
          onAction={() => setEditing({ ...BLANK })}
        />
      ) : (
        <div className="border border-border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground border-b border-border bg-muted/40">
                <th className="w-8" />
                <th className="px-3 py-2 font-medium">Service</th>
                <th className="px-3 py-2 font-medium">Vendor</th>
                <th className="px-3 py-2 font-medium">Contact</th>
                <th className="px-3 py-2 font-medium">Frequency</th>
                <th className="px-3 py-2 font-medium text-right">Rate</th>
                <th className="px-3 py-2 font-medium">Billing cycle</th>
                <th className="px-3 py-2 font-medium">Next due</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const isOpen = expanded.has(row.id);
                const due = daysUntil(row.next_due_date, today);
                const overdue = due !== null && due < 0;
                const dueSoon = due !== null && due >= 0 && due <= DUE_SOON_DAYS;
                const rowTone = overdue
                  ? "bg-red-50 dark:bg-red-950/20"
                  : dueSoon ? "bg-amber-50 dark:bg-amber-950/20" : "";
                const linkedVendor = row.vendor_id ? vendorById.get(row.vendor_id) : null;

                return (
                  <React.Fragment key={row.id}>
                    <tr
                      id={recordAnchorId(row.id)}
                      className={`border-b border-border last:border-0 cursor-pointer hover:bg-muted/30 ${rowTone}`}
                      onClick={() => toggle(row.id)}
                    >
                      <td className="pl-3 text-muted-foreground">
                        {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </td>
                      <td className="px-3 py-2 font-medium">{humanize(row.service_type)}</td>
                      <td className="px-3 py-2">
                        <span className="inline-flex items-center gap-1">
                          {linkedVendor && <Link2 className="w-3 h-3 text-muted-foreground" />}
                          {linkedVendor ? vendorLabel(linkedVendor) : text(row.vendor_name)}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <div>{text(row.contact_name)}</div>
                        {(row.contact_phone || row.contact_email) && (
                          <div className="text-xs text-muted-foreground">
                            {[row.contact_phone, row.contact_email].filter(Boolean).join(" · ")}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2">{text(humanize(row.frequency))}</td>
                      <td className="px-3 py-2 text-right">{fmtMoney(row.rate)}</td>
                      <td className="px-3 py-2">{text(row.billing_cycle)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {fmtDate(row.next_due_date)}
                        {overdue && <ToneBadge tone="red" className="ml-2">Overdue</ToneBadge>}
                        {dueSoon && <ToneBadge tone="amber" className="ml-2">{due}d</ToneBadge>}
                      </td>
                      <td className="px-3 py-2">
                        <ToneBadge tone={STATUS_TONE[row.status] || "grey"}>{humanize(row.status)}</ToneBadge>
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit"
                                onClick={() => setEditing(row)}>
                          <Pencil className="w-3.5 h-3.5" />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Delete"
                                onClick={() => setDeleting(row)}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </td>
                    </tr>

                    {isOpen && (
                      <tr className="bg-muted/20 border-b border-border last:border-0">
                        <td />
                        <td colSpan={9} className="px-3 py-3">
                          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                            <DetailItem label="Contract start">{fmtDate(row.contract_start_date)}</DetailItem>
                            <DetailItem label="Contract end">{fmtDate(row.contract_end_date)}</DetailItem>
                            <DetailItem label="Last service">{fmtDate(row.last_service_date)}</DetailItem>
                            <DetailItem label="Next service">{fmtDate(row.next_service_date)}</DetailItem>
                            <DetailItem label="Required reason" className="sm:col-span-2">
                              <span className="whitespace-pre-wrap">{text(row.required_reason)}</span>
                            </DetailItem>
                            <DetailItem label="Notes" className="sm:col-span-2">
                              <span className="whitespace-pre-wrap">{text(row.notes)}</span>
                            </DetailItem>
                            <div className="sm:col-span-2 lg:col-span-4">
                              <FacilityDocuments
                                facilityId={facilityId}
                                entityType="service_contract"
                                entityId={row.id}
                                title="Contract documents"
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

      <ServiceDialog
        row={editing}
        vendors={vendors}
        onClose={() => setEditing(null)}
        onSave={(values) => saveMutation.mutate({ id: editing?.id, values })}
        saving={saveMutation.isPending}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title="Delete this service contract?"
        description={`${humanize(deleting?.service_type) || "This contract"} will be permanently removed.`}
        onConfirm={() => deleteMutation.mutate(deleting.id)}
        busy={deleteMutation.isPending}
      />
    </div>
  );
}

function ServiceDialog({ row, vendors, onClose, onSave, saving }) {
  const open = !!row;
  const isNew = open && !row.id;
  const [form, setForm] = useState(BLANK);

  useEffect(() => { if (open) setForm({ ...BLANK, ...row }); }, [open, row]);

  const set = (field) => (value) => setForm(f => ({ ...f, [field]: value }));

  const vendorOptions = useMemo(
    () => vendors
      .filter(v => v.is_active !== false)
      .map(v => ({ value: v.id, label: vendorLabel(v) })),
    [vendors],
  );

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add service contract" : "Edit service contract"}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Service type" value={form.service_type} onChange={set("service_type")}
                       options={optionList("service_type")} />
          <SelectField label="Status" value={form.status} onChange={set("status")}
                       options={optionList("service_status")} />

          <SelectField label="Vendor record" value={form.vendor_id} onChange={set("vendor_id")}
                       options={vendorOptions} allowEmpty placeholder="Not linked"
                       hint="Optional link to the vendor table." />
          <TextField label="Vendor name (free text)" value={form.vendor_name} onChange={set("vendor_name")}
                     hint="Used when the company has no vendor record." />

          <TextField label="Contact name" value={form.contact_name} onChange={set("contact_name")} />
          <TextField label="Contact phone" value={form.contact_phone} onChange={set("contact_phone")} />
          <TextField label="Contact email" value={form.contact_email} onChange={set("contact_email")} />
          <SelectField label="Frequency" value={form.frequency} onChange={set("frequency")}
                       options={optionList("service_frequency")} allowEmpty />

          <NumberField label="Rate" value={form.rate} onChange={set("rate")} />
          <TextField label="Billing cycle" value={form.billing_cycle} onChange={set("billing_cycle")}
                     placeholder="e.g. monthly, per visit" />

          <DateField label="Contract start" value={form.contract_start_date} onChange={set("contract_start_date")} />
          <DateField label="Contract end" value={form.contract_end_date} onChange={set("contract_end_date")} />
          <DateField label="Last service" value={form.last_service_date} onChange={set("last_service_date")} />
          <DateField label="Next service" value={form.next_service_date} onChange={set("next_service_date")} />
          <DateField label="Next due" value={form.next_due_date} onChange={set("next_due_date")} />

          <TextAreaField label="Required reason" className="sm:col-span-2" rows={2}
                         value={form.required_reason} onChange={set("required_reason")}
                         placeholder="e.g. Title 22 fire alarm monitoring requirement" />
          <TextAreaField label="Notes" className="sm:col-span-2" value={form.notes} onChange={set("notes")} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => onSave(form)} disabled={saving || !form.service_type}>
            {saving ? "Saving…" : isNew ? "Add service" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
