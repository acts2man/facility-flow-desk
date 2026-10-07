/**
 * Operations → Utilities. facility_utility_account, grouped by utility_type.
 *
 * The row is the summary line; expanding it reveals the portal/login block.
 * Neither the portal password nor the security questions are part of the
 * add/edit form's write path — both move only through save_facility_credential
 * (see FacilityCredentialBlock). On a brand-new account the row is inserted
 * first, then the PIN prompt stores the password against the id that insert
 * returned.
 */

import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ChevronDown, ChevronRight, Pencil, Plug, Trash2, Zap,
} from "lucide-react";
import {
  createRow, deleteRow, humanize, listUtilityAccounts, optionList, updateRow,
} from "@/lib/facilityOperationsData";
import FacilityCredentialBlock, {
  SetSecretDialog, useFacilityPinStatus,
} from "@/components/carehome/operations/FacilityCredentialField";
import {
  CheckboxField, ConfirmDialog, DetailItem, EmptyState, ErrorState, ExternalLink,
  Field, ListSkeleton, NumberField, SelectField, TabHeader, TextAreaField, TextField,
  ToneBadge, fmtMoney, text,
} from "@/components/carehome/operations/opsUi";

const STATUS_TONE = {
  active: "green",
  pending: "amber",
  not_set_up: "amber",
  inactive: "grey",
};

const BLANK = {
  utility_type: "electric",
  provider: "",
  account_number: "",
  account_holder: "",
  parcel_number: "",
  portal_url: "",
  login_username: "",
  recovery_email: "",
  contact_phone: "",
  autopay: false,
  payment_method: "",
  paying_bank_label: "",
  due_day: "",
  typical_amount: "",
  status: "active",
  notes: "",
};

export default function UtilitiesTab({ facilityId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [expanded, setExpanded] = useState(() => new Set());
  const [editing, setEditing] = useState(null);   // row | {} for add | null
  const [deleting, setDeleting] = useState(null);
  // Password typed while creating a record that does not exist yet.
  const [pendingCredential, setPendingCredential] = useState(null);

  const { data: pinStatus } = useFacilityPinStatus();

  const queryKey = ["facility-ops", "utilities", facilityId];
  const { data: rows = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listUtilityAccounts(facilityId),
    enabled: !!facilityId,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey });

  const saveMutation = useMutation({
    mutationFn: async ({ id, values, newPassword }) => {
      if (id) {
        await updateRow("facility_utility_account", id, values);
        return { id, newPassword };
      }
      const created = await createRow("facility_utility_account", { ...values, facility_id: facilityId });
      return { id: created.id, newPassword, created: true };
    },
    onSuccess: ({ id, newPassword, created }) => {
      invalidate();
      setEditing(null);
      toast({ title: created ? "Utility account added" : "Utility account updated" });
      // The record now exists, so its password can be stored against its id.
      if (newPassword) setPendingCredential({ recordId: id, password: newPassword });
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => deleteRow("facility_utility_account", id),
    onSuccess: () => { invalidate(); setDeleting(null); toast({ title: "Utility account deleted" }); },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const grouped = useMemo(() => {
    const map = new Map();
    for (const row of rows) {
      const key = row.utility_type || "other";
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [rows]);

  const toggle = (id) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  return (
    <div className="space-y-4">
      <TabHeader
        title="Utilities"
        description="Provider accounts, autopay set-up and portal logins for this home."
        actionLabel="Add utility"
        onAction={() => setEditing({ ...BLANK })}
      />

      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} what="utility accounts" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Plug}
          title="No utility accounts yet"
          description="Add the electric, gas, water, trash and internet accounts for this home."
          actionLabel="Add utility"
          onAction={() => setEditing({ ...BLANK })}
        />
      ) : (
        <div className="space-y-5">
          {grouped.map(([type, group]) => (
            <div key={type} className="border border-border rounded-lg overflow-hidden">
              <div className="flex items-center gap-2 px-3 py-2 bg-muted/50 border-b border-border">
                <Zap className="w-3.5 h-3.5 text-muted-foreground" />
                <span className="text-sm font-medium">{humanize(type)}</span>
                <span className="text-xs text-muted-foreground">
                  {group.length} account{group.length === 1 ? "" : "s"}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground border-b border-border">
                      <th className="w-8" />
                      <th className="px-3 py-2 font-medium">Provider</th>
                      <th className="px-3 py-2 font-medium">Account #</th>
                      <th className="px-3 py-2 font-medium">Account holder</th>
                      <th className="px-3 py-2 font-medium">Autopay</th>
                      <th className="px-3 py-2 font-medium">Payment method</th>
                      <th className="px-3 py-2 font-medium">Due day</th>
                      <th className="px-3 py-2 font-medium text-right">Typical</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                      <th className="px-3 py-2 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.map(row => {
                      const isOpen = expanded.has(row.id);
                      return (
                        <React.Fragment key={row.id}>
                          <tr
                            className="border-b border-border last:border-0 hover:bg-muted/30 cursor-pointer"
                            onClick={() => toggle(row.id)}
                          >
                            <td className="pl-3 text-muted-foreground">
                              {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                            </td>
                            <td className="px-3 py-2 font-medium">{text(row.provider)}</td>
                            <td className="px-3 py-2 font-mono text-xs">{text(row.account_number)}</td>
                            <td className="px-3 py-2">{text(row.account_holder)}</td>
                            <td className="px-3 py-2">
                              {row.autopay
                                ? <ToneBadge tone="green">Autopay</ToneBadge>
                                : <ToneBadge tone="grey">Manual</ToneBadge>}
                            </td>
                            <td className="px-3 py-2">{text(humanize(row.payment_method))}</td>
                            <td className="px-3 py-2">{text(row.due_day)}</td>
                            <td className="px-3 py-2 text-right">{fmtMoney(row.typical_amount)}</td>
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
                                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                  <DetailItem label="Portal URL"><ExternalLink href={row.portal_url} /></DetailItem>
                                  <DetailItem label="Login username">{text(row.login_username)}</DetailItem>
                                  <DetailItem label="Recovery email">{text(row.recovery_email)}</DetailItem>
                                  <DetailItem label="Contact phone">{text(row.contact_phone)}</DetailItem>
                                  <DetailItem label="Parcel number">{text(row.parcel_number)}</DetailItem>
                                  <DetailItem label="Paying bank">{text(row.paying_bank_label)}</DetailItem>
                                  <DetailItem label="Notes" className="sm:col-span-2 lg:col-span-3">
                                    <span className="whitespace-pre-wrap">{text(row.notes)}</span>
                                  </DetailItem>
                                  <div className="sm:col-span-2 lg:col-span-3">
                                    <FacilityCredentialBlock
                                      target="utility"
                                      recordId={row.id}
                                      last4={row.password_last4}
                                      passwordUpdatedAt={row.password_updated_at}
                                      securityQaUpdatedAt={row.security_qa_updated_at}
                                      pinStatus={pinStatus}
                                      onSaved={invalidate}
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
            </div>
          ))}
        </div>
      )}

      <UtilityDialog
        row={editing}
        pinStatus={pinStatus}
        onClose={() => setEditing(null)}
        onSave={(values, newPassword) =>
          saveMutation.mutate({ id: editing?.id, values, newPassword })}
        saving={saveMutation.isPending}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title="Delete this utility account?"
        description={`${deleting?.provider || "This account"} and its stored portal credentials will be permanently removed.`}
        onConfirm={() => deleteMutation.mutate(deleting.id)}
        busy={deleteMutation.isPending}
      />

      {/* Second half of the "new record with a password" flow. */}
      <SetSecretDialog
        open={!!pendingCredential}
        onOpenChange={() => setPendingCredential(null)}
        target="utility"
        recordId={pendingCredential?.recordId}
        presetValue={pendingCredential?.password}
        onSaved={invalidate}
      />
    </div>
  );
}

function UtilityDialog({ row, onClose, onSave, saving, pinStatus }) {
  const open = !!row;
  const isNew = open && !row.id;
  const [form, setForm] = useState(BLANK);
  const [newPassword, setNewPassword] = useState("");

  React.useEffect(() => {
    if (open) {
      setForm({ ...BLANK, ...row });
      setNewPassword("");
    }
  }, [open, row]);

  const set = (field) => (value) => setForm(f => ({ ...f, [field]: value }));

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add utility account" : "Edit utility account"}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Utility type" value={form.utility_type} onChange={set("utility_type")}
                       options={optionList("utility_type")} />
          <TextField label="Provider" value={form.provider} onChange={set("provider")}
                     placeholder="SMUD, PG&E, City of Sacramento…" />
          <TextField label="Account number" value={form.account_number} onChange={set("account_number")} />
          <TextField label="Account holder" value={form.account_holder} onChange={set("account_holder")} />
          <TextField label="Parcel number" value={form.parcel_number} onChange={set("parcel_number")} />
          <SelectField label="Status" value={form.status} onChange={set("status")}
                       options={optionList("utility_status")} />

          <SelectField label="Payment method" value={form.payment_method} onChange={set("payment_method")}
                       options={optionList("utility_payment_method")} allowEmpty />
          <TextField label="Paying bank label" value={form.paying_bank_label} onChange={set("paying_bank_label")}
                     placeholder="e.g. Chase …4821" />
          <TextField label="Due day" value={form.due_day} onChange={set("due_day")}
                     placeholder="e.g. 15, or 'varies'" />
          <NumberField label="Typical amount" value={form.typical_amount} onChange={set("typical_amount")} />

          <div className="sm:col-span-2">
            <CheckboxField label="Autopay is set up" checked={form.autopay} onChange={set("autopay")} />
          </div>

          <TextField label="Portal URL" value={form.portal_url} onChange={set("portal_url")}
                     placeholder="https://…" />
          <TextField label="Login username" value={form.login_username} onChange={set("login_username")} />
          <TextField label="Recovery email" value={form.recovery_email} onChange={set("recovery_email")} />
          <TextField label="Contact phone" value={form.contact_phone} onChange={set("contact_phone")} />

          {/* A password can only be captured here for a NEW record: the PIN
              prompt fires after the insert returns an id. Existing records use
              the PIN-gated field on the expanded row. */}
          {isNew && pinStatus?.can_access && pinStatus?.has_pin && (
            <Field
              label="Portal password (optional)"
              className="sm:col-span-2"
              hint="Stored encrypted. You will be asked for your 6-digit PIN once the account is created."
            >
              <Input
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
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
          <Button
            onClick={() => onSave(form, isNew ? newPassword.trim() : "")}
            disabled={saving || !form.provider?.trim() || !form.utility_type}
          >
            {saving ? "Saving…" : isNew ? "Add account" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
