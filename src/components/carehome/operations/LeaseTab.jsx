/**
 * Operations → Lease. facility_lease.
 *
 * One current lease (any row not yet marked 'ended') renders as a card with an
 * Edit dialog; every ended lease drops into a read-only history list below it.
 *
 * Access follows the database (migration 20261212191500_facility_lease_role_gate.sql), by primary functional role:
 *   - can WRITE (app_manager, executive_director, office_manager): everything below.
 *   - can READ only (accounting_manager, resident_services_coordinator): the same cards and history, no Add / Edit.
 *   - anyone else: the tab is hidden (OperationsTab), and if this component is ever reached it shows a notice and never queries,
 *     because the database would answer with zero rows and "No lease on file" would be a false statement.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { FileSignature, Lock, Pencil } from "lucide-react";
import {
  createRow, humanize, listLeases, optionList, updateLeaseRow,
} from "@/lib/facilityOperationsData";
import { useAuth } from "@/lib/AuthContext";
import { canViewFacilityLease, canWriteFacilityLease } from "@/lib/permissions";
import { FacilityDocumentsDisclosure } from "@/components/carehome/operations/FacilityDocuments";
import {
  CheckboxField, DateField, DetailItem, EmptyState, ErrorState, ListSkeleton, NumberField,
  SelectField, TabHeader, TextAreaField, TextField, ToneBadge, fmtDate, fmtMoney,
  recordAnchorId, text, useScrollToRecord,
} from "@/components/carehome/operations/opsUi";

const STATUS_TONE = { active: "green", pending: "amber", ended: "grey" };

const BLANK = {
  landlord_name: "", landlord_phone: "", landlord_email: "", landlord_address: "",
  is_related_party: false, monthly_rent: "", rent_effective_year: "", payment_method: "",
  payment_due_day: "", lease_start_date: "", lease_end_date: "", deposit_amount: "",
  status: "active", notes: "",
};

export default function LeaseTab({ facilityId, focusId = null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { functionalRole } = useAuth();
  const canRead = canViewFacilityLease(functionalRole);
  const canWrite = canWriteFacilityLease(functionalRole);
  const [editing, setEditing] = useState(null);

  const queryKey = ["facility-ops", "lease", facilityId];
  const { data: rows = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listLeases(facilityId),
    enabled: !!facilityId && canRead,
  });

  const { current, history } = useMemo(() => ({
    current: rows.find(r => r.status !== "ended") || null,
    history: rows.filter(r => r.status === "ended"),
  }), [rows]);

  useScrollToRecord(focusId);

  const saveMutation = useMutation({
    mutationFn: ({ id, values }) =>
      id
        ? updateLeaseRow(id, values)
        : createRow("facility_lease", { ...values, facility_id: facilityId }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey });
      setEditing(null);
      toast({ title: vars.id ? "Lease updated" : "Lease added" });
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  if (!canRead) {
    return (
      <div className="space-y-4">
        <TabHeader title="Lease" description="Landlord, rent and term for the building this home occupies." />
        <EmptyState
          icon={Lock}
          title="Lease details are not available for your role"
          description="Leases are limited to the owner, executive and office seats, accounting and resident services."
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <TabHeader
        title="Lease"
        description="Landlord, rent and term for the building this home occupies."
        actionLabel={canWrite && !current ? "Add lease" : undefined}
        onAction={canWrite && !current ? () => setEditing({ ...BLANK }) : undefined}
      />
      {!canWrite && (
        <p className="text-xs text-muted-foreground flex items-center gap-1.5" data-testid="lease-view-only">
          <Lock className="w-3 h-3" /> View only. Your role can read leases but not add or change them.
        </p>
      )}

      {isLoading ? (
        <ListSkeleton rows={2} />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="the lease" />
      ) : !current && history.length === 0 ? (
        <EmptyState
          icon={FileSignature}
          title="No lease on file"
          description={canWrite
            ? "Record the landlord, monthly rent and lease term for this home."
            : "No lease has been recorded for this home yet."}
          actionLabel={canWrite ? "Add lease" : undefined}
          onAction={canWrite ? () => setEditing({ ...BLANK }) : undefined}
        />
      ) : (
        <div className="space-y-5">
          {current && (
            <Card id={recordAnchorId(current.id)}>
              <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
                <CardTitle className="text-sm flex items-center gap-2">
                  {text(current.landlord_name, "Landlord not named")}
                  <ToneBadge tone={STATUS_TONE[current.status] || "grey"}>{humanize(current.status)}</ToneBadge>
                  {current.is_related_party && <ToneBadge tone="blue">Related party</ToneBadge>}
                </CardTitle>
                {canWrite && (
                  <Button size="sm" variant="outline" onClick={() => setEditing(current)}>
                    <Pencil className="w-3.5 h-3.5 mr-1" /> Edit
                  </Button>
                )}
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <DetailItem label="Landlord phone">{text(current.landlord_phone)}</DetailItem>
                  <DetailItem label="Landlord email">{text(current.landlord_email)}</DetailItem>
                  <DetailItem label="Landlord address" className="lg:col-span-1">
                    <span className="whitespace-pre-wrap">{text(current.landlord_address)}</span>
                  </DetailItem>
                  <DetailItem label="Monthly rent">
                    {fmtMoney(current.monthly_rent)}
                    {current.rent_effective_year ? ` (${current.rent_effective_year})` : ""}
                  </DetailItem>
                  <DetailItem label="Payment method">{text(humanize(current.payment_method))}</DetailItem>
                  <DetailItem label="Due day">{text(current.payment_due_day)}</DetailItem>
                  <DetailItem label="Lease start">{fmtDate(current.lease_start_date)}</DetailItem>
                  <DetailItem label="Lease end">{fmtDate(current.lease_end_date)}</DetailItem>
                  <DetailItem label="Deposit">{fmtMoney(current.deposit_amount)}</DetailItem>
                  {current.notes && (
                    <DetailItem label="Notes" className="sm:col-span-2 lg:col-span-3">
                      <span className="whitespace-pre-wrap">{current.notes}</span>
                    </DetailItem>
                  )}
                </div>

                <FacilityDocumentsDisclosure
                  facilityId={facilityId}
                  entityType="lease"
                  entityId={current.id}
                  title="Lease documents"
                  label="Documents (agreement, amendments)"
                  defaultOpen={focusId === current.id}
                />
              </CardContent>
            </Card>
          )}

          {!current && (
            <EmptyState
              icon={FileSignature}
              title="No active lease"
              description={canWrite
                ? "Every lease on file has ended. Add the current one to keep rent and term up to date."
                : "Every lease on file has ended."}
              actionLabel={canWrite ? "Add lease" : undefined}
              onAction={canWrite ? () => setEditing({ ...BLANK }) : undefined}
            />
          )}

          {history.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                Lease history ({history.length})
              </h4>
              <div className="border border-border rounded-lg divide-y divide-border">
                {history.map(h => (
                  <div key={h.id} id={recordAnchorId(h.id)} className="p-3 space-y-2">
                    <div className="grid gap-2 sm:grid-cols-4 text-sm">
                      <div className="font-medium">
                        {text(h.landlord_name, "Landlord not named")}
                        {h.is_related_party && <ToneBadge tone="blue" className="ml-2">Related party</ToneBadge>}
                      </div>
                      <div className="text-muted-foreground">
                        {fmtDate(h.lease_start_date)} – {fmtDate(h.lease_end_date)}
                      </div>
                      <div className="text-muted-foreground">{fmtMoney(h.monthly_rent)} / mo</div>
                      <div className="text-muted-foreground">Deposit {fmtMoney(h.deposit_amount)}</div>
                    </div>
                    <FacilityDocumentsDisclosure
                      facilityId={facilityId}
                      entityType="lease"
                      entityId={h.id}
                      title="Lease documents"
                      label="Documents"
                      defaultOpen={focusId === h.id}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {canWrite && (
        <LeaseDialog
          row={editing}
          onClose={() => setEditing(null)}
          onSave={(values) => saveMutation.mutate({ id: editing?.id, values })}
          saving={saveMutation.isPending}
        />
      )}
    </div>
  );
}

function LeaseDialog({ row, onClose, onSave, saving }) {
  const open = !!row;
  const isNew = open && !row.id;
  const [form, setForm] = useState(BLANK);

  useEffect(() => { if (open) setForm({ ...BLANK, ...row }); }, [open, row]);

  const set = (field) => (value) => setForm(f => ({ ...f, [field]: value }));

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add lease" : "Edit lease"}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Landlord name" value={form.landlord_name} onChange={set("landlord_name")} />
          <TextField label="Landlord phone" value={form.landlord_phone} onChange={set("landlord_phone")} />
          <TextField label="Landlord email" value={form.landlord_email} onChange={set("landlord_email")} />
          <SelectField label="Status" value={form.status} onChange={set("status")}
                       options={optionList("lease_status")} />
          <TextAreaField label="Landlord address" className="sm:col-span-2" rows={2}
                         value={form.landlord_address} onChange={set("landlord_address")} />

          <NumberField label="Monthly rent" value={form.monthly_rent} onChange={set("monthly_rent")} />
          <NumberField label="Rent effective year" step="1" value={form.rent_effective_year}
                       onChange={set("rent_effective_year")} placeholder="2026" />
          <SelectField label="Payment method" value={form.payment_method} onChange={set("payment_method")}
                       options={optionList("lease_payment_method")} allowEmpty />
          <NumberField label="Payment due day" step="1" value={form.payment_due_day}
                       onChange={set("payment_due_day")} placeholder="1–31" />
          <DateField label="Lease start" value={form.lease_start_date} onChange={set("lease_start_date")} />
          <DateField label="Lease end" value={form.lease_end_date} onChange={set("lease_end_date")} />
          <NumberField label="Deposit amount" value={form.deposit_amount} onChange={set("deposit_amount")} />

          <div className="sm:col-span-2">
            <CheckboxField
              label="Related-party lease"
              hint="Landlord is an owner, officer or affiliate of the operating entity."
              checked={form.is_related_party}
              onChange={set("is_related_party")}
            />
          </div>

          <TextAreaField label="Notes" className="sm:col-span-2" value={form.notes} onChange={set("notes")} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => onSave(form)} disabled={saving}>
            {saving ? "Saving…" : isNew ? "Add lease" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
