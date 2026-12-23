/**
 * Operations → Insurance. facility_insurance_policy, one card per policy.
 *
 * A policy whose premium is invoiced on another home's bill carries
 * paid_with_facility_id; the card says so by name instead of leaving the
 * payment schedule looking unfunded. Anything expiring inside 60 days is
 * flagged.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { Paperclip, Pencil, ShieldCheck, Trash2, X } from "lucide-react";
import { uploadFacilityDocuments } from "@/lib/facilityDocumentsData";
import { todayLA } from "@/lib/dateLA";
import {
  createRow, deleteRow, facilityLabel, humanize, listFacilitiesForPicker,
  listInsurancePolicies, optionList, updateRow,
} from "@/lib/facilityOperationsData";
import { FacilityDocumentsDisclosure } from "@/components/carehome/operations/FacilityDocuments";
import {
  CheckboxField, ConfirmDialog, DateField, DetailItem, EmptyState, ErrorState, ListSkeleton,
  NumberField, SelectField, TabHeader, TextAreaField, TextField, ToneBadge, daysUntil,
  fmtDate, fmtMoney, recordAnchorId, text, useScrollToRecord,
} from "@/components/carehome/operations/opsUi";

const EXPIRING_SOON_DAYS = 60;

const STATUS_TONE = { active: "green", pending: "amber", expired: "red", cancelled: "grey" };

const BLANK = {
  carrier: "", policy_number: "", coverage_type: "general_liability", is_active: true,
  effective_date: "", expiration_date: "", premium_total: "", payment_start_date: "",
  number_of_payments: "", amount_per_payment: "", paid_with_facility_id: "",
  agent_name: "", agent_phone: "", agent_email: "", status: "active", llc_id: "", notes: "",
};

export default function InsuranceTab({ facilityId, focusId = null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const queryKey = ["facility-ops", "insurance", facilityId];
  const { data: rows = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listInsurancePolicies(facilityId),
    enabled: !!facilityId,
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facility-ops", "facility-picker"],
    queryFn: listFacilitiesForPicker,
    staleTime: 5 * 60 * 1000,
  });
  const facilityById = useMemo(() => new Map(facilities.map(f => [f.id, f])), [facilities]);

  const saveMutation = useMutation({
    mutationFn: async ({ id, values, files }) => {
      let policyId = id;
      if (id) await updateRow("facility_insurance_policy", id, values);
      else policyId = (await createRow("facility_insurance_policy", { ...values, facility_id: facilityId })).id;
      let uploadError = null;
      if (files?.length) {
        try {
          await uploadFacilityDocuments({
            facilityId, entityType: "insurance_policy", entityId: policyId, files,
            documentType: "insurance_policy", title: values.carrier || null,
          });
        } catch (e) { uploadError = e; }
      }
      return { policyId, uploadError };
    },
    onSuccess: ({ uploadError }, vars) => {
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ["facility-documents"] });
      setEditing(null);
      if (uploadError) {
        toast({ title: vars.id ? "Policy updated" : "Policy added", description: `The documents did not upload (${uploadError.message}). Open the policy's Documents section to try again.`, variant: "destructive" });
      } else {
        toast({ title: vars.id ? "Policy updated" : "Policy added", description: vars.files?.length ? `${vars.files.length} document(s) uploaded.` : undefined });
      }
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => deleteRow("facility_insurance_policy", id),
    onSuccess: () => { qc.invalidateQueries({ queryKey }); setDeleting(null); toast({ title: "Policy deleted" }); },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  useScrollToRecord(focusId);

  const expiringCount = rows.filter(r => {
    const d = daysUntil(r.expiration_date, today);
    return d !== null && d <= EXPIRING_SOON_DAYS;
  }).length;

  return (
    <div className="space-y-4">
      <TabHeader
        title="Insurance"
        description="Policies covering this home, their premium schedule and the agent to call."
        actionLabel="Add policy"
        onAction={() => setEditing({ ...BLANK })}
      >
        {expiringCount > 0 && (
          <ToneBadge tone="amber">{expiringCount} expiring within {EXPIRING_SOON_DAYS} days</ToneBadge>
        )}
      </TabHeader>

      {isLoading ? (
        <ListSkeleton rows={3} />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="insurance policies" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          title="No policies on file"
          description="Add general liability, property and any other coverage for this home."
          actionLabel="Add policy"
          onAction={() => setEditing({ ...BLANK })}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {rows.map(row => {
            const d = daysUntil(row.expiration_date, today);
            const expired = d !== null && d < 0;
            const expiringSoon = d !== null && d >= 0 && d <= EXPIRING_SOON_DAYS;
            const paidWith = row.paid_with_facility_id ? facilityById.get(row.paid_with_facility_id) : null;

            return (
              <Card
                key={row.id}
                id={recordAnchorId(row.id)}
                className={expired ? "border-red-300 dark:border-red-900" : expiringSoon ? "border-amber-300 dark:border-amber-900" : ""}
              >
                <CardHeader className="pb-3 flex-row items-start justify-between space-y-0 gap-2">
                  <div className="min-w-0">
                    <CardTitle className="text-sm">{text(row.carrier, "Carrier not named")}</CardTitle>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {humanize(row.coverage_type)}
                      {row.policy_number ? ` · ${row.policy_number}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit"
                            onClick={() => setEditing(row)}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Delete"
                            onClick={() => setDeleting(row)}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </CardHeader>

                <CardContent className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <ToneBadge tone={STATUS_TONE[row.status] || "grey"}>{humanize(row.status)}</ToneBadge>
                    {expired && <ToneBadge tone="red">Expired {fmtDate(row.expiration_date)}</ToneBadge>}
                    {expiringSoon && <ToneBadge tone="amber">Expires in {d} days</ToneBadge>}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <DetailItem label="Effective">{fmtDate(row.effective_date)}</DetailItem>
                    <DetailItem label="Expires">{fmtDate(row.expiration_date)}</DetailItem>
                    <DetailItem label="Premium total">{fmtMoney(row.premium_total)}</DetailItem>
                    <DetailItem label="Payment start">{fmtDate(row.payment_start_date)}</DetailItem>
                    <DetailItem label="Payments">
                      {row.number_of_payments
                        ? `${row.number_of_payments} × ${fmtMoney(row.amount_per_payment)}`
                        : fmtMoney(row.amount_per_payment)}
                    </DetailItem>
                    <DetailItem label="Agent">
                      <div>{text(row.agent_name)}</div>
                      {(row.agent_phone || row.agent_email) && (
                        <div className="text-xs text-muted-foreground">
                          {[row.agent_phone, row.agent_email].filter(Boolean).join(" · ")}
                        </div>
                      )}
                    </DetailItem>
                  </div>

                  {row.paid_with_facility_id && (
                    <p className="text-xs text-muted-foreground border-t border-border pt-2">
                      Billed together with{" "}
                      <span className="font-medium text-foreground">
                        {paidWith ? facilityLabel(paidWith) : "another facility"}
                      </span>
                    </p>
                  )}

                  {row.notes && (
                    <p className="text-xs text-muted-foreground whitespace-pre-wrap border-t border-border pt-2">
                      {row.notes}
                    </p>
                  )}

                  <FacilityDocumentsDisclosure
                    facilityId={facilityId}
                    entityType="insurance_policy"
                    entityId={row.id}
                    title="Policy documents"
                    label="Documents (COI, declarations)"
                    defaultOpen
                  />
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <PolicyDialog
        row={editing}
        facilities={facilities}
        currentFacilityId={facilityId}
        onClose={() => setEditing(null)}
        onSave={(values, files) => saveMutation.mutate({ id: editing?.id, values, files })}
        saving={saveMutation.isPending}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title="Delete this policy?"
        description={`${deleting?.carrier || "This policy"}${deleting?.policy_number ? ` (${deleting.policy_number})` : ""} will be permanently removed.`}
        onConfirm={() => deleteMutation.mutate(deleting.id)}
        busy={deleteMutation.isPending}
      />
    </div>
  );
}

function PolicyDialog({ row, facilities, currentFacilityId, onClose, onSave, saving }) {
  const open = !!row;
  const isNew = open && !row.id;
  const [form, setForm] = useState(BLANK);
  const [files, setFiles] = useState([]);

  useEffect(() => { if (open) { setForm({ ...BLANK, ...row }); setFiles([]); } }, [open, row]);

  const set = (field) => (value) => setForm(f => ({ ...f, [field]: value }));

  const facilityOptions = useMemo(
    () => facilities
      .filter(f => f.id !== currentFacilityId)
      .map(f => ({ value: f.id, label: facilityLabel(f) })),
    [facilities, currentFacilityId],
  );

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add insurance policy" : "Edit insurance policy"}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Carrier" value={form.carrier} onChange={set("carrier")} />
          <TextField label="Policy number" value={form.policy_number} onChange={set("policy_number")} />
          <SelectField label="Coverage type" value={form.coverage_type} onChange={set("coverage_type")}
                       options={optionList("insurance_coverage_type")} />
          <SelectField label="Status" value={form.status} onChange={set("status")}
                       options={optionList("insurance_status")} />

          <DateField label="Effective date" value={form.effective_date} onChange={set("effective_date")} />
          <DateField label="Expiration date" value={form.expiration_date} onChange={set("expiration_date")} />

          <NumberField label="Premium total" value={form.premium_total} onChange={set("premium_total")} />
          <DateField label="Payment start date" value={form.payment_start_date}
                     onChange={set("payment_start_date")} />
          <NumberField label="Number of payments" step="1" value={form.number_of_payments}
                       onChange={set("number_of_payments")} />
          <NumberField label="Amount per payment" value={form.amount_per_payment}
                       onChange={set("amount_per_payment")} />

          <TextField label="Agent name" value={form.agent_name} onChange={set("agent_name")} />
          <TextField label="Agent phone" value={form.agent_phone} onChange={set("agent_phone")} />
          <TextField label="Agent email" value={form.agent_email} onChange={set("agent_email")} />
          <TextField label="LLC code" value={form.llc_id} onChange={set("llc_id")}
                     placeholder="LLC-0001" hint="Entity the premium is paid by, if tracked." />

          <SelectField
            label="Billed together with"
            className="sm:col-span-2"
            value={form.paid_with_facility_id}
            onChange={set("paid_with_facility_id")}
            options={facilityOptions}
            allowEmpty
            placeholder="Billed on its own"
            hint="Set when this premium appears on another home's invoice."
          />

          <div className="sm:col-span-2">
            <CheckboxField label="Policy is active" checked={form.is_active} onChange={set("is_active")} />
          </div>

          <TextAreaField label="Notes" className="sm:col-span-2" value={form.notes} onChange={set("notes")} />

          <div className="sm:col-span-2 space-y-2 border-t border-border pt-3">
            <p className="text-sm font-medium">Insurance documents</p>
            <p className="text-xs text-muted-foreground">
              Attach the policy, certificate of insurance or declarations pages. They upload when you save and show under this
              policy&apos;s Documents section.
            </p>
            <label className="inline-flex items-center gap-2 text-sm cursor-pointer rounded-md border border-input px-3 py-1.5 hover:bg-muted">
              <Paperclip className="w-4 h-4" /> Choose files
              <input type="file" multiple className="hidden"
                     onChange={(e) => { setFiles(f => [...f, ...Array.from(e.target.files || [])]); e.target.value = ""; }} />
            </label>
            {files.map((f, i) => (
              <div key={`${f.name}-${i}`} className="flex items-center justify-between text-xs rounded bg-muted px-2 py-1">
                <span className="truncate">{f.name}</span>
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(list => list.filter((_, j) => j !== i))}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => onSave(form, files)} disabled={saving || !form.coverage_type}>
            {saving ? "Saving…" : isNew ? "Add policy" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
