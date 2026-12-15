/**
 * Operations -> Fire Extinguishers. One row per service visit (facility_fire_extinguisher_service); the home's current
 * expiration is the latest one on file.
 *
 * Saving a record is all it takes: the database raises the reminder task 60 days before the current expiration (to the
 * home's Administrator Overseer, else the Team Leads) and closes it when a later expiration is saved. Rules and the
 * role list: src/lib/fireExtinguisher.js; database: migration 20261215185000_fire_extinguisher_service.sql.
 */

import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { ChevronDown, ChevronRight, Flame, Pencil, Trash2 } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { useAuth } from "@/lib/AuthContext";
import {
  createRow, deleteFireExtinguisherRow, listFireExtinguisherServices, updateFireExtinguisherRow,
} from "@/lib/facilityOperationsData";
import {
  COMPLETE_BY_DAYS, REMINDER_LEAD_DAYS, canDeleteFireExtinguisher, currentRecord, expirationStatus, validateRecord,
} from "@/lib/fireExtinguisher";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import {
  ConfirmDialog, DateField, DetailItem, EmptyState, ErrorState, ListSkeleton, TabHeader, TextAreaField, TextField,
  ToneBadge, fmtDate, recordAnchorId, text, useFocusedRecord,
} from "@/components/carehome/operations/opsUi";

const BLANK = { service_date: "", expiration_date: "", vendor_name: "", notes: "" };

export default function FireExtinguishersTab({ facilityId, focusId = null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, isReadOnly } = useAuth();
  const today = todayLA();
  const canDelete = canDeleteFireExtinguisher(user?.role) && !isReadOnly;
  const [expanded, setExpanded] = useState(() => new Set());
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const queryKey = ["facility-ops", "fire-extinguishers", facilityId];
  const { data: rows = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listFireExtinguisherServices(facilityId),
    enabled: !!facilityId,
  });

  const saveMutation = useMutation({
    mutationFn: ({ id, values }) =>
      id
        ? updateFireExtinguisherRow(id, values)
        : createRow("facility_fire_extinguisher_service", { ...values, facility_id: facilityId }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      setEditing(null);
      toast({ title: vars.id ? "Service record updated" : "Service record added" });
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => deleteFireExtinguisherRow(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey }); setDeleting(null); toast({ title: "Service record deleted" }); },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const toggle = (id) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });
  useFocusedRecord(focusId, setExpanded);

  const current = currentRecord(rows);
  const status = expirationStatus(current, today);

  return (
    <div className="space-y-4">
      <TabHeader
        title="Fire Extinguishers"
        description={`Each service visit and when it expires. ${REMINDER_LEAD_DAYS} days before the current expiration the home's overseer gets a task to book the service; it closes when the new dates are saved here.`}
        actionLabel={isReadOnly ? undefined : "Add service"}
        onAction={isReadOnly ? undefined : () => setEditing({ ...BLANK })}
      />

      {!isLoading && !error && (
        <div className="border border-border rounded-lg p-4 flex flex-wrap items-center gap-x-6 gap-y-2">
          <div>
            <div className="text-xs text-muted-foreground">Current expiration</div>
            <div className="text-lg font-semibold">{current ? fmtDate(current.expiration_date) : "None on file"}</div>
          </div>
          <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
          {status.completeBy && status.days !== null && status.days <= REMINDER_LEAD_DAYS && (
            <div className="text-sm">
              <span className="text-muted-foreground">Complete the service by </span>
              <span className="font-medium">{fmtDate(status.completeBy)}</span>
              <span className="text-muted-foreground"> ({COMPLETE_BY_DAYS} days before it expires)</span>
            </div>
          )}
        </div>
      )}

      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="fire extinguisher records" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Flame}
          title="No fire extinguisher service on file"
          description="Add the last service date and the expiration date from the service tag or receipt."
          actionLabel={isReadOnly ? undefined : "Add service"}
          onAction={isReadOnly ? undefined : () => setEditing({ ...BLANK })}
        />
      ) : (
        <div className="border border-border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground border-b border-border bg-muted/40">
                <th className="w-8" />
                <th className="px-3 py-2 font-medium">Service date</th>
                <th className="px-3 py-2 font-medium">Expiration</th>
                <th className="px-3 py-2 font-medium">Vendor</th>
                <th className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const isOpen = expanded.has(row.id);
                const isCurrent = current && row.id === current.id;
                return (
                  <React.Fragment key={row.id}>
                    <tr
                      id={recordAnchorId(row.id)}
                      className="border-b border-border last:border-0 cursor-pointer hover:bg-muted/30"
                      onClick={() => toggle(row.id)}
                    >
                      <td className="pl-3 text-muted-foreground">
                        {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </td>
                      <td className="px-3 py-2">{fmtDate(row.service_date)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {fmtDate(row.expiration_date)}
                        {isCurrent && <ToneBadge tone={status.tone} className="ml-2">Current</ToneBadge>}
                      </td>
                      <td className="px-3 py-2">{text(row.vendor_name)}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        {!isReadOnly && (
                          <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit"
                                  onClick={() => setEditing(row)}>
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>
                        )}
                        {canDelete && (
                          <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Delete"
                                  onClick={() => setDeleting(row)}>
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        )}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-muted/20 border-b border-border last:border-0">
                        <td />
                        <td colSpan={4} className="px-3 py-3">
                          <div className="grid gap-3 sm:grid-cols-2">
                            <DetailItem label="Notes" className="sm:col-span-2">
                              <span className="whitespace-pre-wrap">{text(row.notes)}</span>
                            </DetailItem>
                            <div className="sm:col-span-2">
                              <FacilityDocuments
                                facilityId={facilityId}
                                entityType="fire_extinguisher"
                                entityId={row.id}
                                title="Receipt and service documents"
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
        onClose={() => setEditing(null)}
        onSave={(values) => saveMutation.mutate({ id: editing?.id, values })}
        saving={saveMutation.isPending}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title="Delete this service record?"
        description={`The record expiring ${fmtDate(deleting?.expiration_date)} will be permanently removed.`}
        onConfirm={() => deleteMutation.mutate(deleting.id)}
        busy={deleteMutation.isPending}
      />
    </div>
  );
}

function ServiceDialog({ row, onClose, onSave, saving }) {
  const open = !!row;
  const isNew = open && !row.id;
  const [form, setForm] = useState(BLANK);
  useEffect(() => { if (open) setForm({ ...BLANK, ...row }); }, [open, row]);
  const set = (field) => (value) => setForm(f => ({ ...f, [field]: value }));
  const problem = validateRecord(form);

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add fire extinguisher service" : "Edit fire extinguisher service"}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <DateField label="Service date" value={form.service_date} onChange={set("service_date")} />
          <DateField label="Expiration date" value={form.expiration_date} onChange={set("expiration_date")}
                     hint="From the service tag or receipt." />
          <TextField label="Vendor" className="sm:col-span-2" value={form.vendor_name} onChange={set("vendor_name")}
                     placeholder="Fire extinguisher company" />
          <TextAreaField label="Notes" className="sm:col-span-2" value={form.notes} onChange={set("notes")} />
        </div>
        {problem && form.expiration_date !== "" && (
          <p className="text-sm text-destructive">{problem}</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => onSave(form)} disabled={saving || !!problem}
                  title={problem || undefined}>
            {saving ? "Saving…" : isNew ? "Add service" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
