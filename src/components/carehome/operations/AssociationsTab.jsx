/**
 * Operations → Associations. facility_association.
 *
 * The people CCLD ties to this home: licensee, administrators, RBHC, board
 * members, authorized representatives.
 *
 * PHI/PII BOUNDARY: when a row points at a staff record the name renders as a
 * link to that staff profile and NOTHING ELSE about the person is fetched or
 * shown here — in particular no SSN, which stays behind the PIN-gated reveal on
 * the staff profile itself.
 *
 * Removal is a soft delete (status='removed' + date_removed). Association
 * history is a licensing record; this screen never hard-deletes a row.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { Check, ChevronDown, ChevronRight, Pencil, Search, UserMinus, Users, X } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import {
  associationName, createRow, humanize, listAssociations, listStaffForPicker, optionList,
  removeAssociation, staffLabel, updateRow,
} from "@/lib/facilityOperationsData";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import {
  CheckboxField, ConfirmDialog, DateField, DetailItem, EmptyState, ErrorState, Field,
  ListSkeleton, SelectField, TabHeader, TextAreaField, TextField, ToneBadge, fmtDate,
  recordAnchorId, useFocusedRecord,
} from "@/components/carehome/operations/opsUi";

const STATUS_TONE = { active: "green", pending: "amber", removed: "grey" };

const BLANK = {
  staff_id: "", person_name: "", association_role: "administrator", pin_code: "",
  date_associated: "", lic500_on_file: false, background_clearance_date: "",
  certificate_expiration_date: "", status: "active", notes: "",
};

export default function AssociationsTab({ facilityId, focusId = null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [includeRemoved, setIncludeRemoved] = useState(false);
  const [editing, setEditing] = useState(null);
  const [removingRow, setRemovingRow] = useState(null);
  const [expanded, setExpanded] = useState(() => new Set());

  const toggle = (id) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  useFocusedRecord(focusId, setExpanded);

  const queryKey = ["facility-ops", "associations", facilityId, includeRemoved];
  const { data: rows = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listAssociations(facilityId, { includeRemoved }),
    enabled: !!facilityId,
  });

  const { data: staff = [] } = useQuery({
    queryKey: ["facility-ops", "staff-picker"],
    queryFn: listStaffForPicker,
    staleTime: 5 * 60 * 1000,
  });

  const staffById = useMemo(() => new Map(staff.map(s => [s.id, s])), [staff]);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["facility-ops", "associations", facilityId] });

  const saveMutation = useMutation({
    mutationFn: ({ id, values }) =>
      id
        ? updateRow("facility_association", id, values)
        : createRow("facility_association", { ...values, facility_id: facilityId }),
    onSuccess: (_d, vars) => {
      invalidate();
      setEditing(null);
      toast({ title: vars.id ? "Association updated" : "Association added" });
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const removeMutation = useMutation({
    mutationFn: (id) => removeAssociation(id, todayLA()),
    onSuccess: () => { invalidate(); setRemovingRow(null); toast({ title: "Association removed" }); },
    onError: (err) => toast({ title: "Remove failed", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <TabHeader
        title="Associations"
        description="People CCLD associates with this home — licensee, administrators, RBHC and representatives."
        actionLabel="Add person"
        onAction={() => setEditing({ ...BLANK })}
      >
        <Button
          size="sm"
          variant={includeRemoved ? "secondary" : "outline"}
          onClick={() => setIncludeRemoved(v => !v)}
        >
          {includeRemoved ? "Hide removed" : "Show removed"}
        </Button>
      </TabHeader>

      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="associations" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Users}
          title={includeRemoved ? "No associations recorded" : "No active associations"}
          description="Add the licensee, administrator and anyone else CCLD associates with this home."
          actionLabel="Add person"
          onAction={() => setEditing({ ...BLANK })}
        />
      ) : (
        <div className="border border-border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground border-b border-border bg-muted/40">
                <th className="w-8" />
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Role</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Date associated</th>
                <th className="px-3 py-2 font-medium">LIC 500 on file</th>
                <th className="px-3 py-2 font-medium">Certificate expires</th>
                <th className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <React.Fragment key={row.id}>
                <tr
                  id={recordAnchorId(row.id)}
                  className="border-b border-border last:border-0 hover:bg-muted/30 cursor-pointer"
                  onClick={() => toggle(row.id)}
                >
                  <td className="pl-3 text-muted-foreground">
                    {expanded.has(row.id) ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                  </td>
                  <td className="px-3 py-2 font-medium" onClick={(e) => e.stopPropagation()}>
                    {row.staff_id ? (
                      <Link to={`/staff/${row.staff_id}`} className="text-blue-600 hover:underline">
                        {associationName(row, staffById)}
                      </Link>
                    ) : (
                      associationName(row, staffById)
                    )}
                  </td>
                  <td className="px-3 py-2">{humanize(row.association_role)}</td>
                  <td className="px-3 py-2">
                    <ToneBadge tone={STATUS_TONE[row.status] || "grey"}>{humanize(row.status)}</ToneBadge>
                    {row.status === "removed" && row.date_removed && (
                      <span className="text-xs text-muted-foreground ml-2">{fmtDate(row.date_removed)}</span>
                    )}
                  </td>
                  <td className="px-3 py-2">{fmtDate(row.date_associated)}</td>
                  <td className="px-3 py-2">
                    {row.lic500_on_file
                      ? <span className="inline-flex items-center gap-1 text-emerald-600"><Check className="w-3.5 h-3.5" />Yes</span>
                      : <span className="inline-flex items-center gap-1 text-muted-foreground"><X className="w-3.5 h-3.5" />No</span>}
                  </td>
                  <td className="px-3 py-2">{fmtDate(row.certificate_expiration_date)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                    <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit"
                            onClick={() => setEditing(row)}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    {row.status !== "removed" && (
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Remove"
                              onClick={() => setRemovingRow(row)}>
                        <UserMinus className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </td>
                </tr>

                {expanded.has(row.id) && (
                  <tr className="bg-muted/20 border-b border-border last:border-0">
                    <td />
                    <td colSpan={7} className="px-3 py-3 space-y-3">
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <DetailItem label="PIN code">
                          {row.pin_code ? <span className="font-mono">{row.pin_code}</span> : "—"}
                        </DetailItem>
                        <DetailItem label="Background clearance">
                          {fmtDate(row.background_clearance_date)}
                        </DetailItem>
                        <DetailItem label="Date removed">{fmtDate(row.date_removed)}</DetailItem>
                        <DetailItem label="Notes" className="sm:col-span-2 lg:col-span-4">
                          <span className="whitespace-pre-wrap">{row.notes || "—"}</span>
                        </DetailItem>
                      </div>
                      <FacilityDocuments
                        facilityId={facilityId}
                        entityType="association"
                        entityId={row.id}
                        title="Certificates & clearances"
                      />
                    </td>
                  </tr>
                )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <AssociationDialog
        row={editing}
        staff={staff}
        onClose={() => setEditing(null)}
        onSave={(values) => saveMutation.mutate({ id: editing?.id, values })}
        saving={saveMutation.isPending}
      />

      <ConfirmDialog
        open={!!removingRow}
        onOpenChange={(v) => !v && setRemovingRow(null)}
        title="Remove this association?"
        description={`${removingRow ? associationName(removingRow, staffById) : "This person"} will be marked removed as of today. The record is kept for licensing history — nothing is deleted.`}
        confirmLabel="Remove"
        onConfirm={() => removeMutation.mutate(removingRow.id)}
        busy={removeMutation.isPending}
      />
    </div>
  );
}

/** Searchable staff list. Selecting sets staff_id; clearing frees person_name. */
function StaffPicker({ staff, value, onChange }) {
  const [query, setQuery] = useState("");
  const selected = staff.find(s => s.id === value);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = q
      ? staff.filter(s => `${staffLabel(s)} ${s.role || ""}`.toLowerCase().includes(q))
      : staff.filter(s => s.status === "active");
    return pool.slice(0, 25);
  }, [staff, query]);

  if (selected) {
    return (
      <div className="flex items-center gap-2 border border-border rounded-md px-3 py-2">
        <span className="text-sm font-medium flex-1">{staffLabel(selected)}</span>
        {selected.role && <span className="text-xs text-muted-foreground">{humanize(selected.role)}</span>}
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => onChange("")} title="Clear">
          <X className="w-3.5 h-3.5" />
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="pl-8"
          placeholder="Search staff by name or role…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="max-h-40 overflow-y-auto border border-border rounded-md divide-y divide-border">
        {matches.length === 0 ? (
          <p className="text-xs text-muted-foreground p-3">No staff match that search.</p>
        ) : (
          matches.map(s => (
            <button
              key={s.id}
              type="button"
              className="w-full text-left px-3 py-2 hover:bg-muted/50 flex items-center justify-between gap-2"
              onClick={() => onChange(s.id)}
            >
              <span className="text-sm">{staffLabel(s)}</span>
              <span className="text-xs text-muted-foreground">{humanize(s.role)}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

function AssociationDialog({ row, staff, onClose, onSave, saving }) {
  const open = !!row;
  const isNew = open && !row.id;
  const [form, setForm] = useState(BLANK);
  // A person is EITHER a staff record or a free-text name — chk_assoc_identity
  // requires at least one, and mixing them makes the display ambiguous.
  const [mode, setMode] = useState("staff");

  useEffect(() => {
    if (!open) return;
    setForm({ ...BLANK, ...row });
    setMode(row?.staff_id ? "staff" : row?.person_name ? "manual" : "staff");
  }, [open, row]);

  const set = (field) => (value) => setForm(f => ({ ...f, [field]: value }));

  const identityOk = mode === "staff" ? !!form.staff_id : !!form.person_name?.trim();

  const submit = () => {
    // Only one identity column is written, so a switched mode cannot leave the
    // other one behind.
    onSave({
      ...form,
      staff_id: mode === "staff" ? form.staff_id : "",
      person_name: mode === "manual" ? form.person_name : "",
    });
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add association" : "Edit association"}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex gap-2">
            <Button size="sm" variant={mode === "staff" ? "default" : "outline"} onClick={() => setMode("staff")}>
              Staff member
            </Button>
            <Button size="sm" variant={mode === "manual" ? "default" : "outline"} onClick={() => setMode("manual")}>
              Not a staff record
            </Button>
          </div>

          {mode === "staff" ? (
            <Field label="Staff member" hint="Links this association to the staff profile. No SSN is shown here.">
              <StaffPicker staff={staff} value={form.staff_id} onChange={set("staff_id")} />
            </Field>
          ) : (
            <TextField label="Person name" value={form.person_name} onChange={set("person_name")}
                       placeholder="Full legal name as filed with CCLD" />
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Role" value={form.association_role} onChange={set("association_role")}
                         options={optionList("association_role")} />
            <SelectField label="Status" value={form.status} onChange={set("status")}
                         options={optionList("association_status")} />
            <TextField label="PIN code" value={form.pin_code} onChange={set("pin_code")}
                       hint="The CCLD-issued association PIN, if one was assigned." />
            <DateField label="Date associated" value={form.date_associated} onChange={set("date_associated")} />
            <DateField label="Background clearance date" value={form.background_clearance_date}
                       onChange={set("background_clearance_date")} />
            <DateField label="Certificate expiration" value={form.certificate_expiration_date}
                       onChange={set("certificate_expiration_date")} />
            <div className="sm:col-span-2">
              <CheckboxField label="LIC 500 on file" checked={form.lic500_on_file} onChange={set("lic500_on_file")} />
            </div>
            <TextAreaField label="Notes" className="sm:col-span-2" value={form.notes} onChange={set("notes")} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving || !identityOk}>
            {saving ? "Saving…" : isNew ? "Add person" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
