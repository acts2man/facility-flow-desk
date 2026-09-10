import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, Loader2, AlertTriangle, Save } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { fetchAchEnrollmentsForStaff, savePayeeNameAtBank, describeWriteError, normalizePayeeName } from "@/lib/achEnrollmentData";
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
 * Only payee_name_at_bank, and only on an ACTIVE enrollment. That column is
 * what the bank's own payee list shows for the account — "Peti, Ateilaite",
 * letters transposed, is correct if that is what the statement will say. It is
 * the one fact the payment dialog cannot answer for itself, so it must be
 * settable somewhere the operator lands anyway. Most rows are blank
 * (the column was never capturable from any screen); this is where they get
 * filled in as they come up.
 *
 * Status, dates and bank details are read-only here: they are set from the
 * ACH Setups screen, where the enrollment's lifecycle lives.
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
            </p>
            <ul className="divide-y">
              {rows.map((row) => (
                <PayeeRow
                  key={row.id || `${row.staff_id}::${row.llc_id}`}
                  row={row}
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

function PayeeRow({ row, companyName, staffId, staffName, akaNames }) {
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
        {[
          row.bank_name || null,
          row.account_last4 ? `…${row.account_last4}` : null,
          approved ? `approved ${approved}` : submitted ? `submitted ${submitted}` : null,
        ].filter(Boolean).join(" · ") || "No bank details on file"}
      </div>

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
