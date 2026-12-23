import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, Loader2, AlertTriangle, Save, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import {
  fetchAchEnrollmentsForStaff,
  savePayeeNameAtBank,
  saveAccountLast4,
  saveBankName,
  describeLast4Change,
  wouldChangeAny,
  isValidLast4,
  describeWriteError,
  normalizePayeeName,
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
 *
 * 1. payee_name_at_bank, on an ACTIVE enrollment only. That column is what the
 *    bank's own payee list shows for the account — "Peti, Ateilaite", letters
 *    transposed, is correct if that is what the statement will say. It is the
 *    one fact the payment dialog cannot answer for itself. Most rows are blank
 *    (the column was never capturable from any screen); this is where they get
 *    filled in as they come up.
 *
 * 2. account_last4, which PROPAGATES. The standing rule is that every ACH setup
 *    for one worker carries the same last 4 — it is one bank account, whoever is
 *    paying from it — so saving it here writes it at EVERY company the worker is
 *    set up at, behind a confirmation that names the old value, the new one and
 *    how many companies move. The field appears on every row because any row is
 *    a legitimate place to notice the number is wrong; all of them propose the
 *    same change. The database does the propagating (save_ach_account_last4),
 *    atomically, and writes one audit_log row per record changed.
 *
 * 3. bank_name, on THAT company's record only. The standing rule covers the
 *    account number; a bank name is a per-record label, written per company by
 *    the Mark Submitted dialog on /ach-setup today, so one edit here does not
 *    silently rewrite twenty.
 *
 * Unlike the payee name, (2) and (3) are NOT gated on status: both are known as
 * soon as the details are collected, which is before the bank approves anything
 * — /ach-setup captures them on a PENDING record already.
 *
 * Status and the submitted / approved dates stay read-only here. They are the
 * enrollment's lifecycle, they live on the ACH Setups screen, and a trigger
 * (trg_ach_enrollment_task_sync) watches them; nothing this card saves names
 * them, so nothing it saves moves a task or fires an alert.
 *
 * ACCESS
 * Rendered only under the profile's payroll gate (the parent checks
 * canAccessPayroll before mounting it). For the two bank-detail fields the same
 * decision is enforced in the database as well, by can_edit_ach_bank_details()
 * — which today is exactly can_run_payout(), the same three roles. The payee
 * name's own write path is unchanged.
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
              including the order and any misspelling. It is what appears on the statement. The
              account last 4 is shared: saving it sets the same number at every company below.
            </p>
            <ul className="divide-y">
              {rows.map((row) => (
                <PayeeRow
                  key={row.id || `${row.staff_id}::${row.llc_id}`}
                  row={row}
                  allRows={rows}
                  companyName={llcLabelFor(row.llc_id)}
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

function PayeeRow({ row, allRows, companyName, staffId, staffName, akaNames }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const stored = row.payee_name_at_bank || "";
  const [draft, setDraft] = useState(stored);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  // Keep the field in step with the record when a refetch brings a new value
  // (a name recorded from the payment dialog while this profile was open).
  const [seenStored, setSeenStored] = useState(stored);
  if (stored !== seenStored) {
    setSeenStored(stored);
    setDraft(stored);
  }

  const editable = row.status === "active";
  const dirty = normalizePayeeName(draft) !== normalizePayeeName(stored);
  const cmp = comparePayeeName(staffName, stored, akaNames);
  const approved = fmtDate(row.approved_on);
  const submitted = fmtDate(row.submitted_on);

  async function save() {
    if (!dirty || saving) return;
    setSaving(true); setError(null);
    try {
      const saved = await savePayeeNameAtBank({ staff_id: staffId, llc_id: row.llc_id, payee_name_at_bank: draft });
      await qc.invalidateQueries({ queryKey: ["staff-ach-enrollments", staffId] });
      qc.invalidateQueries({ queryKey: ["payments-ach-enrolment", staffId, row.llc_id] });
      qc.invalidateQueries({ queryKey: ["ach-enrollments"] });
      toast({
        title: saved.payee_name_at_bank ? "Payee name recorded" : "Payee name cleared",
        description: `${companyName}${saved.payee_name_at_bank ? ` · ${saved.payee_name_at_bank}` : ""}`,
      });
    } catch (e) {
      setError(describeWriteError(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="py-3 first:pt-0 last:pb-0" data-ach-llc={row.llc_id} data-ach-status={row.status}>
      <div className="flex items-center gap-2 flex-wrap">
        <Landmark className="w-3.5 h-3.5 text-muted-foreground" />
        <span className="text-sm font-medium">{companyName}</span>
        <Badge className={`text-xs border-0 ${STATUS_BADGE[row.status] || "bg-gray-100 text-gray-600"}`}>
          {row.status === "active" ? "Active" : row.status === "pending" ? "Awaiting bank approval" : String(row.status || "inactive")}
        </Badge>
      </div>
      <div className="text-xs text-muted-foreground mt-0.5 ml-5.5">
        {approved ? `Approved ${approved}` : submitted ? `Submitted ${submitted}` : "No submission or approval date on file"}
      </div>

      <BankDetailFields
        row={row}
        allRows={allRows}
        staffId={staffId}
        staffName={staffName}
      />

      <div className="mt-2 ml-5.5">
        <label className="text-xs text-muted-foreground" htmlFor={`payee-${row.llc_id}`}>
          Payee name as it reads at the bank
        </label>
        {editable ? (
          <div className="mt-1 flex items-center gap-2 max-w-md">
            <Input
              id={`payee-${row.llc_id}`}
              className="h-8 text-sm"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
              placeholder="Not recorded"
              disabled={saving}
              autoComplete="off"
            />
            <Button type="button" size="sm" variant="outline" className="h-8 shrink-0" disabled={!dirty || saving} onClick={save}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Save className="h-3.5 w-3.5 mr-1" /> Save</>}
            </Button>
          </div>
        ) : (
          <div className="mt-1 text-sm">
            {stored || <span className="text-muted-foreground">Not recorded</span>}
            <span className="block text-xs text-muted-foreground">
              Editable once the bank has approved the payee. Until then it is set from the ACH Setups screen.
            </span>
          </div>
        )}
        {editable && !dirty && cmp === "blank" && (
          <p className="mt-1 text-xs text-muted-foreground">
            Not recorded — the payment dialog will ask for it on the next ACH.
          </p>
        )}
        {!dirty && cmp === "different" && (
          <p className="mt-1 flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300">
            <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
            <span>Bank payee reads "{stored}" for {staffName}. Confirm this is the right account.</span>
          </p>
        )}
        {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
      </div>
    </li>
  );
}

/**
 * The two bank-detail fields on one company's row.
 *
 * ACCOUNT LAST 4 — propagates, so it asks first.
 * The confirmation is built by describeLast4Change() from the rows already on
 * screen (no extra round trip), and it is honest about the state the data is in:
 * 8 of 75 workers on live hold DIFFERENT last 4s across their companies, so
 * "the account ending in X" is sometimes "X or Y", and 13 records hold nothing
 * at all. The toast afterwards reports what the DATABASE actually changed, not
 * what the dialog predicted, so a record added between render and save cannot
 * leave a wrong number on the screen.
 *
 * BANK NAME — propagates the same way (one account per worker means one bank),
 * saved straight away with no confirmation; a blank clears it everywhere.
 *
 * Save is enabled when ANY company's record would change, not only this row's,
 * so a worker whose records disagree can be brought into line from any row.
 *
 * Neither field writes a column itself. Each names the worker and the new
 * value; save_ach_account_last4 /
 * save_ach_bank_name decide which rows move and write the audit history, which
 * the browser cannot do — audit_log has no INSERT grant for `authenticated`.
 */
function BankDetailFields({ row, allRows, staffId, staffName }) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const storedLast4 = row.account_last4 || "";
  const storedBank = row.bank_name || "";

  const [last4, setLast4] = useState(storedLast4);
  const [bank, setBank] = useState(storedBank);
  const [confirming, setConfirming] = useState(false);
  const [savingLast4, setSavingLast4] = useState(false);
  const [savingBank, setSavingBank] = useState(false);
  const [error, setError] = useState(null);

  // Keep the fields in step with the record when a refetch brings new values —
  // which it always does after a propagating save, on every row at once.
  const [seenLast4, setSeenLast4] = useState(storedLast4);
  if (storedLast4 !== seenLast4) { setSeenLast4(storedLast4); setLast4(storedLast4); }
  const [seenBank, setSeenBank] = useState(storedBank);
  if (storedBank !== seenBank) { setSeenBank(storedBank); setBank(storedBank); }

  const rows = Array.isArray(allRows) ? allRows : [row];
  const last4Dirty = wouldChangeAny(rows, "account_last4", last4);
  const last4Valid = isValidLast4(last4.trim());
  const bankDirty = wouldChangeAny(rows, "bank_name", bank);
  const plan = describeLast4Change({ rows, newLast4: last4.trim(), workerName: staffName });

  async function refresh() {
    await qc.invalidateQueries({ queryKey: ["staff-ach-enrollments", staffId] });
    qc.invalidateQueries({ queryKey: ["ach-enrollments"] });
    qc.invalidateQueries({ queryKey: ["ach-gaps"] });
  }

  async function commitLast4() {
    if (savingLast4) return;
    setSavingLast4(true); setError(null);
    try {
      const saved = await saveAccountLast4({ staff_id: staffId, account_last4: last4.trim() });
      setConfirming(false);
      await refresh();
      const n = Number(saved?.changed_count) || 0;
      toast({
        title: n === 0 ? "Already set to that account" : `Account ending in ${saved.new_last4} saved`,
        description: n === 0
          ? "Every company already read that number."
          : `Updated ${n} of ${saved.company_count} ${saved.company_count === 1 ? "company" : "companies"} for ${saved.worker || "this worker"}.`,
      });
    } catch (e) {
      setError(describeWriteError(e));
      setConfirming(false);
    } finally {
      setSavingLast4(false);
    }
  }

  async function commitBank() {
    if (!bankDirty || savingBank) return;
    setSavingBank(true); setError(null);
    try {
      const saved = await saveBankName({ staff_id: staffId, bank_name: bank });
      await refresh();
      const n = Number(saved?.changed_count) || 0;
      const total = Number(saved?.company_count) || rows.length;
      toast({
        title: saved?.new_bank_name ? "Bank name recorded" : "Bank name cleared",
        description: `${saved?.new_bank_name ? `${saved.new_bank_name} · ` : ""}updated ${n} of ${total} ${total === 1 ? "company" : "companies"} for ${saved?.worker || staffName || "this worker"}.`,
      });
    } catch (e) {
      setError(describeWriteError(e));
    } finally {
      setSavingBank(false);
    }
  }

  const busy = savingLast4 || savingBank;

  return (
    <div className="mt-2 ml-5.5 grid gap-3 sm:grid-cols-2 max-w-xl">
      <div>
        <label className="text-xs text-muted-foreground" htmlFor={`ach-last4-${row.llc_id}`}>
          Account last 4
        </label>
        <div className="mt-1 flex items-center gap-2">
          <Input
            id={`ach-last4-${row.llc_id}`}
            className="h-8 text-sm w-24"
            inputMode="numeric"
            maxLength={4}
            value={last4}
            onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && last4Dirty && last4Valid) { e.preventDefault(); setConfirming(true); }
            }}
            placeholder="Not set"
            disabled={busy}
            aria-invalid={last4.trim() !== "" && !last4Valid}
            autoComplete="off"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 shrink-0"
            disabled={!last4Dirty || !last4Valid || busy}
            onClick={() => setConfirming(true)}
          >
            {savingLast4 ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Save className="h-3.5 w-3.5 mr-1" /> Save</>}
          </Button>
        </div>
        {last4.trim() !== "" && !last4Valid ? (
          <p className="mt-1 text-xs text-red-700">Must be exactly four digits.</p>
        ) : (
          <p className="mt-1 flex items-start gap-1 text-xs text-muted-foreground">
            <Users className="w-3 h-3 mt-0.5 shrink-0" />
            <span>
              One account per worker — saving sets this at{" "}
              {rows.length === 1 ? "the 1 company" : `all ${rows.length} companies`} below.
            </span>
          </p>
        )}
      </div>

      <div>
        <label className="text-xs text-muted-foreground" htmlFor={`ach-bank-${row.llc_id}`}>
          Bank name
        </label>
        <div className="mt-1 flex items-center gap-2">
          <Input
            id={`ach-bank-${row.llc_id}`}
            className="h-8 text-sm"
            value={bank}
            onChange={(e) => setBank(e.target.value.slice(0, 120))}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitBank(); } }}
            placeholder="Not recorded"
            disabled={busy}
            autoComplete="off"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 shrink-0"
            disabled={!bankDirty || busy}
            onClick={commitBank}
          >
            {savingBank ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Save className="h-3.5 w-3.5 mr-1" /> Save</>}
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Saved at {rows.length === 1 ? "the 1 company" : `all ${rows.length} companies`} below.
        </p>
      </div>

      {error && <p className="sm:col-span-2 text-xs text-red-700">{error}</p>}

      <Dialog open={confirming} onOpenChange={(open) => { if (!open && !savingLast4) setConfirming(false); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Change this worker's account number everywhere?</DialogTitle>
            <DialogDescription>{plan.ok ? plan.message : plan.error}</DialogDescription>
          </DialogHeader>
          {plan.ok && plan.detail && (
            <p className="text-sm text-amber-800 dark:text-amber-300">{plan.detail}</p>
          )}
          {plan.ok && (
            <p className="text-xs text-muted-foreground">
              Status, submission and approval dates are not changed. Every record changed is written
              to the audit log with the old and new value.
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={savingLast4}>
              Cancel
            </Button>
            <Button onClick={commitLast4} disabled={savingLast4 || !plan.ok}>
              {savingLast4
                ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> Saving…</>
                : <><Save className="h-3.5 w-3.5 mr-1.5" /> Change it everywhere</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
