/**
 * Operations → Licenses. facility_license, one row per license_type.
 *
 * Same credential rule as Utilities: password_encrypted and
 * security_qa_encrypted are never selected, and both secrets move only through
 * save_facility_credential / reveal_facility_credential. `pin_code` is a
 * different thing entirely — the agency-issued renewal PIN printed on the
 * notice — and is a plain column.
 */

import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { BadgeCheck, ChevronDown, ChevronRight, Pencil, Trash2 } from "lucide-react";
import {
  createRow, deleteRow, humanize, listLicenses, optionList, updateRow,
} from "@/lib/facilityOperationsData";
import FacilityCredentialBlock, {
  SetSecretDialog, useFacilityPinStatus,
} from "@/components/carehome/operations/FacilityCredentialField";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import {
  ConfirmDialog, DateField, DetailItem, EmptyState, ErrorState, ExternalLink, Field,
  ListSkeleton, NumberField, SelectField, TabHeader, TextAreaField, TextField, ToneBadge,
  fmtDate, fmtMoney, recordAnchorId, text, useFocusedRecord,
} from "@/components/carehome/operations/opsUi";

// Standing colours are prescribed: good = green, suspended/expired/revoked =
// red, pending = amber. 'closed' is neither good nor a live problem → grey.
const STANDING_TONE = {
  good: "green",
  suspended: "red",
  expired: "red",
  revoked: "red",
  pending: "amber",
  closed: "grey",
};

const BLANK = {
  license_type: "ccld_rcfe", issuing_authority: "", license_number: "", pin_code: "",
  pin_year: "", standing: "good", filing_date: "", issue_date: "", expiration_date: "",
  renewal_due_date: "", renewal_fee: "", last_paid_date: "", statement_of_information_due: "",
  portal_url: "", login_username: "", notes: "",
};

export default function LicensesTab({ facilityId, focusId = null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [expanded, setExpanded] = useState(() => new Set());
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [pendingCredential, setPendingCredential] = useState(null);

  const { data: pinStatus } = useFacilityPinStatus();

  const queryKey = ["facility-ops", "licenses", facilityId];
  const { data: rows = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listLicenses(facilityId),
    enabled: !!facilityId,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey });

  const saveMutation = useMutation({
    mutationFn: async ({ id, values, newPassword }) => {
      if (id) {
        await updateRow("facility_license", id, values);
        return { id, newPassword };
      }
      const created = await createRow("facility_license", { ...values, facility_id: facilityId });
      return { id: created.id, newPassword, created: true };
    },
    onSuccess: ({ id, newPassword, created }) => {
      invalidate();
      setEditing(null);
      toast({ title: created ? "License added" : "License updated" });
      if (newPassword) setPendingCredential({ recordId: id, password: newPassword });
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => deleteRow("facility_license", id),
    onSuccess: () => { invalidate(); setDeleting(null); toast({ title: "License deleted" }); },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const toggle = (id) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  useFocusedRecord(focusId, setExpanded);

  return (
    <div className="space-y-4">
      <TabHeader
        title="Licenses"
        description="CCLD licence, business licences and fire clearance — with renewal dates and portal logins."
        actionLabel="Add license"
        onAction={() => setEditing({ ...BLANK })}
      />

      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="licenses" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={BadgeCheck}
          title="No licenses recorded"
          description="Add the CCLD RCFE licence, city/county business licences and fire clearance."
          actionLabel="Add license"
          onAction={() => setEditing({ ...BLANK })}
        />
      ) : (
        <div className="border border-border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground border-b border-border bg-muted/40">
                <th className="w-8" />
                <th className="px-3 py-2 font-medium">License</th>
                <th className="px-3 py-2 font-medium">Number</th>
                <th className="px-3 py-2 font-medium">Standing</th>
                <th className="px-3 py-2 font-medium">Issuing authority</th>
                <th className="px-3 py-2 font-medium">Filed</th>
                <th className="px-3 py-2 font-medium">Expires</th>
                <th className="px-3 py-2 font-medium">Renewal due</th>
                <th className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const isOpen = expanded.has(row.id);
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
                      <td className="px-3 py-2 font-medium">{humanize(row.license_type)}</td>
                      <td className="px-3 py-2 font-mono text-xs">{text(row.license_number)}</td>
                      <td className="px-3 py-2">
                        {row.standing
                          ? <ToneBadge tone={STANDING_TONE[row.standing] || "grey"}>{humanize(row.standing)}</ToneBadge>
                          : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-3 py-2">{text(row.issuing_authority)}</td>
                      <td className="px-3 py-2">{fmtDate(row.filing_date)}</td>
                      <td className="px-3 py-2">{fmtDate(row.expiration_date)}</td>
                      <td className="px-3 py-2">{fmtDate(row.renewal_due_date)}</td>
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
                        <td colSpan={8} className="px-3 py-3">
                          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            <DetailItem label="Issue date">{fmtDate(row.issue_date)}</DetailItem>
                            <DetailItem label="Renewal fee">{fmtMoney(row.renewal_fee)}</DetailItem>
                            <DetailItem label="Last paid">{fmtDate(row.last_paid_date)}</DetailItem>
                            <DetailItem label="Statement of Information due">
                              {fmtDate(row.statement_of_information_due)}
                            </DetailItem>
                            <DetailItem label="PIN code">
                              {row.pin_code
                                ? <span className="font-mono">{row.pin_code}{row.pin_year ? ` (${row.pin_year})` : ""}</span>
                                : "—"}
                            </DetailItem>
                            <DetailItem label="Portal URL"><ExternalLink href={row.portal_url} /></DetailItem>
                            <DetailItem label="Login username">{text(row.login_username)}</DetailItem>
                            <DetailItem label="Notes" className="sm:col-span-2 lg:col-span-3">
                              <span className="whitespace-pre-wrap">{text(row.notes)}</span>
                            </DetailItem>
                            <div className="sm:col-span-2 lg:col-span-3">
                              <FacilityCredentialBlock
                                target="license"
                                recordId={row.id}
                                last4={row.password_last4}
                                passwordUpdatedAt={row.password_updated_at}
                                securityQaUpdatedAt={row.security_qa_updated_at}
                                pinStatus={pinStatus}
                                onSaved={invalidate}
                              />
                            </div>
                            <div className="sm:col-span-2 lg:col-span-3">
                              <FacilityDocuments
                                facilityId={facilityId}
                                entityType="license"
                                entityId={row.id}
                                title="License documents"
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

      <LicenseDialog
        row={editing}
        pinStatus={pinStatus}
        onClose={() => setEditing(null)}
        onSave={(values, newPassword) => saveMutation.mutate({ id: editing?.id, values, newPassword })}
        saving={saveMutation.isPending}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title="Delete this license?"
        description={`${humanize(deleting?.license_type) || "This license"} and its stored portal credentials will be permanently removed.`}
        onConfirm={() => deleteMutation.mutate(deleting.id)}
        busy={deleteMutation.isPending}
      />

      <SetSecretDialog
        open={!!pendingCredential}
        onOpenChange={() => setPendingCredential(null)}
        target="license"
        recordId={pendingCredential?.recordId}
        presetValue={pendingCredential?.password}
        onSaved={invalidate}
      />
    </div>
  );
}

function LicenseDialog({ row, onClose, onSave, saving, pinStatus }) {
  const open = !!row;
  const isNew = open && !row.id;
  const [form, setForm] = useState(BLANK);
  const [newPassword, setNewPassword] = useState("");

  useEffect(() => {
    if (open) { setForm({ ...BLANK, ...row }); setNewPassword(""); }
  }, [open, row]);

  const set = (field) => (value) => setForm(f => ({ ...f, [field]: value }));

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add license" : "Edit license"}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="License type" value={form.license_type} onChange={set("license_type")}
                       options={optionList("license_type")} />
          <SelectField label="Standing" value={form.standing} onChange={set("standing")}
                       options={optionList("license_standing")} allowEmpty />
          <TextField label="License number" value={form.license_number} onChange={set("license_number")} />
          <TextField label="Issuing authority" value={form.issuing_authority} onChange={set("issuing_authority")}
                     placeholder="CDSS CCLD, City of Sacramento…" />

          <DateField label="Filing date" value={form.filing_date} onChange={set("filing_date")} />
          <DateField label="Issue date" value={form.issue_date} onChange={set("issue_date")} />
          <DateField label="Expiration date" value={form.expiration_date} onChange={set("expiration_date")} />
          <DateField label="Renewal due date" value={form.renewal_due_date} onChange={set("renewal_due_date")} />
          <NumberField label="Renewal fee" value={form.renewal_fee} onChange={set("renewal_fee")} />
          <DateField label="Last paid date" value={form.last_paid_date} onChange={set("last_paid_date")} />
          <DateField label="Statement of Information due" value={form.statement_of_information_due}
                     onChange={set("statement_of_information_due")} />

          <TextField label="PIN code" value={form.pin_code} onChange={set("pin_code")}
                     hint="The renewal PIN printed on the agency notice — not your CRM PIN." />
          <NumberField label="PIN year" step="1" value={form.pin_year} onChange={set("pin_year")}
                       placeholder="2026" />

          <TextField label="Portal URL" value={form.portal_url} onChange={set("portal_url")} placeholder="https://…" />
          <TextField label="Login username" value={form.login_username} onChange={set("login_username")} />

          {isNew && pinStatus?.can_access && pinStatus?.has_pin && (
            <Field
              label="Portal password (optional)"
              className="sm:col-span-2"
              hint="Stored encrypted. You will be asked for your 4-digit PIN once the license is created."
            >
              <Input type="password" autoComplete="new-password" value={newPassword}
                     onChange={(e) => setNewPassword(e.target.value)} />
            </Field>
          )}
          {!isNew && (
            <div className="sm:col-span-2 space-y-1.5">
              <Label className="text-xs text-muted-foreground">Portal password & security questions</Label>
              <p className="text-xs text-muted-foreground">
                Set or change these from the expanded row — they are stored through the
                PIN-gated vault, never with this form.
              </p>
            </div>
          )}

          <TextAreaField label="Notes" className="sm:col-span-2" value={form.notes} onChange={set("notes")} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => onSave(form, isNew ? newPassword.trim() : "")}
                  disabled={saving || !form.license_type}>
            {saving ? "Saving…" : isNew ? "Add license" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
