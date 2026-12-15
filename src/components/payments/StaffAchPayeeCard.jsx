import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, Loader2, AlertTriangle, Save, Pencil, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/lib/AuthContext";
import { canAccessAchSetup } from "@/lib/permissions";
import {
  fetchAchEnrollmentsForStaff, saveEnrollmentBanking, describeWriteError,
  sanitizeLast4Input, bankingMixupWarnings, buildBankingUpdatePayload,
} from "@/lib/achEnrollmentData";
import { getLlcsForMatching } from "@/lib/paymentsData";
import { llcNamer, comparePayeeName } from "@/lib/paymentDecisions";

const STATUS_BADGE = {
  active: "bg-emerald-100 text-emerald-700",
  pending: "bg-yellow-100 text-yellow-700",
};

/**
 * ACH payees — the staff profile's banking section, one row per company this
 * worker has ever been set up at (staff_llc_ach_enrollment is per worker per
 * company, because the bank approves a payee per funding company).
 *
 * WHAT IS EDITABLE HERE
 * Bank name, payee name and the last 4 of the account, on every card whatever
 * its status (pending, active, inactive), through the Edit button. Only a
 * platform admin sees Edit (canAccessAchSetup, the same people who approve
 * payees on the ACH Setups screen); the database refuses the same change from
 * anyone else on an active row (guard_ach_enrollment_banking_fields).
 * An edit never touches status or approved_on, and every edit is audited by
 * the database trigger on the table (who, when, field, old, new).
 *
 * Status and dates stay read-only here: they are set from the ACH Setups
 * screen, where the enrollment's lifecycle lives.
 *
 * Rendered only under the profile's payroll gate (the parent checks
 * canAccessPayroll before mounting it).
 */
export default function StaffAchPayeeCard({ staffId, staffName, akaNames = [] }) {
  const enrolQ = useQuery({
    queryKey: ["staff-ach-enrollments", staffId],
    queryFn: () => fetchAchEnrollmentsForStaff(staffId),
    enabled: !!staffId,
  });
  // Every company, active or not — an old enrollment at a wound-down company
  // still needs its name, not a bare LLC code.
  const llcQ = useQuery({
    queryKey: ["payments-llcs", "all"],
    queryFn: getLlcsForMatching,
    staleTime: 5 * 60 * 1000,
  });
  const llcLabelFor = useMemo(() => llcNamer(llcQ.data || []), [llcQ.data]);
  const { user } = useAuth();
  const canEdit = canAccessAchSetup(user?.role);
  // Never show a bare LLC code: while companies load, or if one cannot be
  // found, say so in words. llcNamer falls back to the code itself.
  const companyNameFor = (llcId) => {
    if (llcQ.isLoading) return "Loading company…";
    const label = llcLabelFor(llcId);
    return !label || label === llcId ? "Company name not found" : label;
  };

  const rows = enrolQ.data || [];

  return (
    <Card className="mb-4">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm text-muted-foreground">ACH Payees</CardTitle>
      </CardHeader>
      <CardContent>
        {enrolQ.isLoading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="w-3 h-3 animate-spin" /> Loading…
          </div>
        ) : enrolQ.isError ? (
          <p className="text-xs text-red-700">{describeWriteError(enrolQ.error)}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Not set up as an ACH payee at any company. Set-ups are recorded on the ACH Setups screen.
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground mb-3">
              The payee name is what the bank's payee list shows for the account — copy it exactly,
              including the order and any misspelling. It is what appears on the statement.
              {canEdit ? " Use Edit to correct the bank name, payee name or last 4." : ""}
            </p>
            <ul className="divide-y">
              {rows.map((row) => (
                <PayeeRow
                  key={row.id || `${row.staff_id}::${row.llc_id}`}
                  row={row}
                  companyName={companyNameFor(row.llc_id)}
                  canEdit={canEdit}
                  staffId={staffId}
                  staffName={staffName}
                  akaNames={akaNames}
                />
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** 'YYYY-MM-DD' → 'MM/DD/YYYY', from the string, never through a Date. */
function fmtDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return m ? `${m[2]}/${m[3]}/${m[1]}` : null;
}

function PayeeRow({ row, companyName, canEdit, staffId, staffName, akaNames }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ bank_name: "", payee_name_at_bank: "", account_last4: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [confirm, setConfirm] = useState(null); // { built } while the last-4 confirm is open

  const stored = row.payee_name_at_bank || "";
  const isApproved = row.status === "active";
  const cmp = comparePayeeName(staffName, stored, akaNames);
  const approved = fmtDate(row.approved_on);
  const submitted = fmtDate(row.submitted_on);
  const warnings = editing ? bankingMixupWarnings(draft) : [];
  const idp = `ach-${row.id || row.llc_id}`;

  function startEdit() {
    setDraft({
      bank_name: row.bank_name || "",
      payee_name_at_bank: row.payee_name_at_bank || "",
      account_last4: row.account_last4 || "",
    });
    setError(null);
    setEditing(true);
  }
  function cancel() { setEditing(false); setConfirm(null); setError(null); }

  async function commit(built) {
    setSaving(true); setError(null);
    try {
      await saveEnrollmentBanking({ id: row.id, payload: built.payload });
      await qc.invalidateQueries({ queryKey: ["staff-ach-enrollments", staffId] });
      qc.invalidateQueries({ queryKey: ["payments-ach-enrolment", staffId, row.llc_id] });
      qc.invalidateQueries({ queryKey: ["ach-enrollments"] });
      toast({
        title: "ACH details updated",
        description: `${companyName} · ${built.changes.map((c) => c.field === "account_last4" ? "last 4" : c.field === "bank_name" ? "bank name" : "payee name").join(", ")}`,
      });
      setEditing(false);
    } catch (e) {
      setError(describeWriteError(e));
    } finally {
      setSaving(false);
      setConfirm(null);
    }
  }

  function save() {
    if (saving) return;
    const built = buildBankingUpdatePayload(draft, row);
    if (!built.ok) { setError(built.error); return; }
    if (built.changes.length === 0) { setEditing(false); return; }
    const last4Change = built.changes.find((c) => c.field === "account_last4");
    if (isApproved && last4Change) { setConfirm({ built, last4Change }); return; }
    commit(built);
  }

  return (
    <li className="py-3 first:pt-0 last:pb-0" data-ach-llc={row.llc_id} data-ach-status={row.status}>
      <div className="flex items-center gap-2 flex-wrap">
        <Landmark className="w-3.5 h-3.5 text-muted-foreground" />
        <span className="text-sm font-medium">{companyName}</span>
        <Badge className={`text-xs border-0 ${STATUS_BADGE[row.status] || "bg-gray-100 text-gray-600"}`}>
          {row.status === "active" ? "Active" : row.status === "pending" ? "Awaiting bank approval" : String(row.status || "inactive")}
        </Badge>
        {canEdit && !editing && (
          <Button type="button" size="sm" variant="outline" className="h-7 ml-auto" onClick={startEdit}>
            <Pencil className="h-3 w-3 mr-1" /> Edit
          </Button>
        )}
      </div>

      {!editing && (
        <>
          <div className="text-xs text-muted-foreground mt-0.5 ml-5.5">
            {[
              row.bank_name || null,
              row.account_last4 ? `…${row.account_last4}` : null,
              approved ? `approved ${approved}` : submitted ? `submitted ${submitted}` : null,
            ].filter(Boolean).join(" · ") || "No bank details on file"}
          </div>
          <div className="mt-2 ml-5.5">
            <div className="text-xs text-muted-foreground">Payee name as it reads at the bank</div>
            <div className="mt-1 text-sm">{stored || <span className="text-muted-foreground">Not recorded</span>}</div>
            {cmp === "blank" && isApproved && (
              <p className="mt-1 text-xs text-muted-foreground">
                Not recorded — the payment dialog will ask for it on the next ACH.
              </p>
            )}
            {cmp === "different" && (
              <p className="mt-1 flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                <span>Bank payee reads "{stored}" for {staffName}. Confirm this is the right account.</span>
              </p>
            )}
          </div>
        </>
      )}

      {editing && (
        <div className="mt-2 ml-5.5 max-w-md space-y-3">
          <div>
            <label className="text-xs text-muted-foreground" htmlFor={`${idp}-bank`}>Bank name</label>
            <Input id={`${idp}-bank`} className="h-8 text-sm mt-1" value={draft.bank_name} disabled={saving} autoComplete="off"
              placeholder="Example: Wells Fargo"
              onChange={(e) => setDraft((d) => ({ ...d, bank_name: e.target.value }))} />
          </div>
          <div>
            <label className="text-xs text-muted-foreground" htmlFor={`${idp}-payee`}>Payee name as it reads at the bank</label>
            <Input id={`${idp}-payee`} className="h-8 text-sm mt-1" value={draft.payee_name_at_bank} disabled={saving} autoComplete="off"
              placeholder="Example: Last, First"
              onChange={(e) => setDraft((d) => ({ ...d, payee_name_at_bank: e.target.value }))} />
          </div>
          <div>
            <label className="text-xs text-muted-foreground" htmlFor={`${idp}-last4`}>Last 4 of the account</label>
            <Input id={`${idp}-last4`} className="h-8 text-sm mt-1 w-24" value={draft.account_last4} disabled={saving} autoComplete="off"
              inputMode="numeric" maxLength={4} placeholder="1234"
              onChange={(e) => setDraft((d) => ({ ...d, account_last4: sanitizeLast4Input(e.target.value) }))} />
            <p className="mt-1 text-xs text-muted-foreground">Exactly 4 digits, numbers only.</p>
          </div>
          {warnings.map((w) => (
            <p key={w} className="flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300" role="alert">
              <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" /><span>{w}</span>
            </p>
          ))}
          {isApproved && (
            <p className="text-xs text-muted-foreground">
              This payee is approved. Editing keeps it approved and keeps the approval date; the change is recorded in the audit log.
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" className="h-8" disabled={saving} onClick={save}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Save className="h-3.5 w-3.5 mr-1" /> Save</>}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-8" disabled={saving} onClick={cancel}>
              <X className="h-3.5 w-3.5 mr-1" /> Cancel
            </Button>
          </div>
        </div>
      )}
      {error && <p className="mt-1 ml-5.5 text-xs text-red-700">{error}</p>}

      <AlertDialog open={!!confirm} onOpenChange={(open) => { if (!open && !saving) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change the account on an approved payee?</AlertDialogTitle>
            <AlertDialogDescription>
              Changing the account on an approved payee. Old: {confirm?.last4Change.old ? `…${confirm.last4Change.old}` : "(none)"}{" "}
              New: {confirm?.last4Change.new ? `…${confirm.last4Change.new}` : "(none)"}. Continue?
              The payee stays approved and the approval date does not change.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Go back</AlertDialogCancel>
            <AlertDialogAction disabled={saving} onClick={(e) => { e.preventDefault(); commit(confirm.built); }}>
              Continue
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
