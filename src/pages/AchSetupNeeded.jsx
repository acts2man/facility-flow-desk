import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Landmark, Mail, Phone, CheckCircle2, Send, AlertTriangle, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { useAuth } from "@/lib/AuthContext";
import { canAccessAchSetup } from "@/lib/permissions";
import { formatCurrency } from "@/lib/financeUtils";
import { todayLA } from "@/lib/dateLA";
import {
  fetchAchGaps,
  fetchAchEnrollments,
  achPairKey,
  groupByCompany,
  isPastCutoff,
  isValidLast4,
  needsBankingDetails,
  markSubmitted,
  markApproved,
  describeWriteError,
} from "@/lib/achEnrollmentData";

/**
 * ACH Setups — the worklist of people who are scheduled to work for a company
 * that has not yet approved them as an ACH payee.
 *
 * WHY THIS IS ITS OWN SCREEN
 * The bank approves a payee per funding company, not per person, so someone can
 * be set up at one company and not another. Approval takes 3 full business days,
 * which means a gap noticed on payday is already a live check. This is the list
 * you work down while sitting in the bank portal.
 *
 * WHAT THE SCREEN DOES — AND DELIBERATELY DOES NOT DO
 * Reads: check_ach_enrollment_gaps(p_dry_run => true). Always a dry run.
 * Writes: staff_llc_ach_enrollment only, keyed on the (staff_id, llc_id) the
 * function returned. Triggers on that table resolve the alert and maintain the
 * single rollup task. NOTHING here creates a task, inserts an alert, or
 * resolves one — the database owns all of that, and duplicating it in the
 * client is exactly how the two got out of step before.
 *
 * WHY THE LIST IS GROUPED BY COMPANY
 * One bank portal at a time. Everything for a company has to be on screen
 * together, biggest exposure first, or the operator is bouncing between logins.
 *
 * ACCESS
 * Exec-only. The route is already blocked for everyone else by Layout's Access
 * Denied panel (canAccess → ACH_SETUP_PATHS in src/lib/permissions.js), so this
 * component does not mount for them and fires no request. The guard below is a
 * second, independent stop for the case where it is rendered outside that
 * layout.
 */
export default function AchSetupNeeded() {
  const { user } = useAuth();
  const isExec = canAccessAchSetup(user?.role);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // The row the "Mark Submitted" dialog is open for, or null.
  const [submitTarget, setSubmitTarget] = useState(null);
  // The row the "Mark Approved" dialog is open for, or null.
  const [approveTarget, setApproveTarget] = useState(null);

  const gapsQuery = useQuery({
    queryKey: ["ach-gaps"],
    queryFn: fetchAchGaps,
    enabled: isExec,
  });

  // Display-only: the submitted_on date for pending rows. Its failure must
  // never take the worklist down — the row falls back to the RPC's own note.
  const enrollmentsQuery = useQuery({
    queryKey: ["ach-enrollments"],
    queryFn: fetchAchEnrollments,
    enabled: isExec,
  });

  const today = todayLA();
  const enrollments = enrollmentsQuery.data;

  const rows = useMemo(
    () => (gapsQuery.data || []).map(row => ({
      ...row,
      enrollment: enrollments?.get(achPairKey(row.staff_id, row.llc_id)) || null,
      pastCutoff: isPastCutoff(row, today),
    })),
    [gapsQuery.data, enrollments, today],
  );

  const companies = useMemo(() => groupByCompany(rows), [rows]);
  const totalExposure = useMemo(() => rows.reduce((sum, r) => sum + r.exposure, 0), [rows]);
  const overdueCount = useMemo(() => rows.filter(r => r.pastCutoff).length, [rows]);

  const refresh = () => {
    // The nav count badge shares the ["ach-gaps"] key, so it drops in step.
    queryClient.invalidateQueries({ queryKey: ["ach-gaps"] });
    queryClient.invalidateQueries({ queryKey: ["ach-enrollments"] });
  };

  // The real database error, verbatim. The operator needs to know whether the
  // write was refused (a constraint, a missing id) or the network dropped.
  const writeError = (err) => {
    console.error("[AchSetups] write failed", err);
    toast({
      title: "Could not save that change",
      description: describeWriteError(err),
      variant: "destructive",
    });
  };

  const submitMutation = useMutation({
    mutationFn: markSubmitted,
    onSuccess: (_data, vars) => {
      setSubmitTarget(null);
      toast({ title: `${vars.worker} marked as submitted to the bank` });
      refresh();
    },
    onError: writeError,
  });

  const approveMutation = useMutation({
    mutationFn: markApproved,
    onSuccess: (_data, vars) => {
      setApproveTarget(null);
      const named = String(vars.payee_name_at_bank || "").trim();
      toast({
        title: `${vars.worker} marked as approved`,
        description: named ? `Bank payee recorded as "${named}"` : undefined,
      });
      refresh();
    },
    onError: writeError,
  });

  const busy = submitMutation.isPending || approveMutation.isPending;

  if (!isExec) return null;

  return (
    <div className="p-4 md:p-6">
      <PageHeader
        title="ACH Setups"
        description="The bank needs 3 full business days to approve a new payee. Anyone listed here will be paid by live check if they are not set up before the cutoff."
      >
        <Button
          variant="outline"
          size="sm"
          onClick={refresh}
          disabled={gapsQuery.isFetching}
        >
          <RefreshCw className={`w-4 h-4 mr-1.5 ${gapsQuery.isFetching ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </PageHeader>

      {gapsQuery.isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : gapsQuery.isError ? (
        <EmptyState
          icon={Landmark}
          title="Could not load the worklist"
          description={describeWriteError(gapsQuery.error)}
        />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3 mb-6">
            <SummaryTile label="Open gaps" value={rows.length} />
            <SummaryTile label="Total exposure" value={formatCurrency(totalExposure)} />
            <SummaryTile
              label="Past cutoff"
              value={overdueCount}
              tone={overdueCount > 0 ? "text-red-700" : undefined}
            />
          </div>

          {companies.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title="Nothing waiting on the bank"
              description="Everyone is approved as an ACH payee at every company they are scheduled to work for."
            />
          ) : (
            <div className="space-y-4">
              {companies.map(company => (
                <Card key={company.llc_name}>
                  <CardContent className="p-0">
                    <div className="px-4 py-3 border-b bg-muted/40">
                      <div className="font-semibold text-foreground truncate">
                        {company.llc_name}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {company.rows.length}{" "}
                        {company.rows.length === 1 ? "person" : "people"} ·{" "}
                        {formatCurrency(company.exposure)} at risk
                      </div>
                    </div>

                    <ul className="divide-y">
                      {company.rows.map(row => (
                        <GapRow
                          key={achPairKey(row.staff_id, row.llc_id)}
                          row={row}
                          busy={busy}
                          onSubmit={() => setSubmitTarget(row)}
                          onApprove={() => setApproveTarget(row)}
                        />
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      <MarkSubmittedDialog
        row={submitTarget}
        busy={submitMutation.isPending}
        onClose={() => { if (!submitMutation.isPending) setSubmitTarget(null); }}
        onConfirm={(fields) => submitMutation.mutate({
          staff_id: submitTarget.staff_id,
          llc_id: submitTarget.llc_id,
          worker: submitTarget.worker,
          ...fields,
        })}
      />

      <MarkApprovedDialog
        row={approveTarget}
        busy={approveMutation.isPending}
        onClose={() => { if (!approveMutation.isPending) setApproveTarget(null); }}
        onConfirm={(fields) => approveMutation.mutate({
          staff_id: approveTarget.staff_id,
          llc_id: approveTarget.llc_id,
          worker: approveTarget.worker,
          ...fields,
        })}
      />
    </div>
  );
}

function SummaryTile({ label, value, tone }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className={`text-2xl font-semibold mt-1 ${tone || "text-foreground"}`}>{value}</div>
      </CardContent>
    </Card>
  );
}

/** 'YYYY-MM-DD' → 'Sep 8, 2026'. Null-safe; junk renders as the raw value. */
function longDate(value) {
  if (!value) return "—";
  try {
    return format(parseISO(String(value).slice(0, 10)), "MMM d, yyyy");
  } catch {
    return String(value);
  }
}

/**
 * One person at one company.
 *
 * A row the bank already has ("pending") reads "Submitted <date> — awaiting
 * approval" and offers ONLY Mark Approved — resubmitting would restart the
 * 3-day clock for no reason. Every other row shows the function's note verbatim
 * (it says exactly what is needed) and offers both actions. Mark Approved is
 * always available: the bank can approve a payee that was set up outside this
 * screen.
 */
function GapRow({ row, busy, onSubmit, onApprove }) {
  const pending = row.gap === "pending";
  const submittedOn = row.enrollment?.submitted_on || null;
  const chase = needsBankingDetails(row);

  const rowClass = row.pastCutoff
    ? "bg-red-50 border-l-4 border-l-red-500"
    : "";

  return (
    <li className={`flex items-start gap-3 px-4 py-3 ${rowClass}`}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-foreground">{row.worker}</span>
          {pending ? (
            <Badge className="text-xs border-0 bg-yellow-100 text-yellow-700">Awaiting bank approval</Badge>
          ) : (
            <Badge className="text-xs border-0 bg-red-100 text-red-700">Not set up</Badge>
          )}
          {row.pastCutoff && (
            <Badge className="text-xs border-0 bg-red-600 text-white inline-flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" /> Past cutoff
            </Badge>
          )}
          {chase && !pending && (
            <Badge className="text-xs border-0 bg-gray-100 text-gray-700">Needs banking details</Badge>
          )}
        </div>

        <div className="text-xs text-muted-foreground mt-0.5">
          {row.llc_name} · {row.days} {row.days === 1 ? "day" : "days"} scheduled ·{" "}
          {formatCurrency(row.exposure)} at risk
        </div>

        <div className="text-sm text-foreground mt-1">
          {pending && submittedOn
            ? `Submitted ${longDate(submittedOn)} — awaiting approval`
            : row.note}
        </div>

        <dl className="mt-1.5 grid grid-cols-[auto_1fr] sm:flex sm:flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
          <dt className="sm:hidden">Payday</dt>
          <dd><span className="hidden sm:inline">Payday </span><span className="text-foreground">{longDate(row.payday)}</span></dd>
          <dt className="sm:hidden">Set up by</dt>
          <dd><span className="hidden sm:inline">Set up by </span><span className={row.pastCutoff ? "text-red-700 font-medium" : "text-foreground"}>{longDate(row.setup_by)}</span></dd>
          <dt className="sm:hidden">Days left</dt>
          <dd>
            <span className="hidden sm:inline">Days left </span>
            <span className={row.pastCutoff ? "text-red-700 font-medium" : "text-foreground"}>
              {row.days_left == null ? "—" : row.days_left}
            </span>
          </dd>
          {row.account_last4 && (
            <>
              <dt className="sm:hidden">Account</dt>
              <dd><span className="hidden sm:inline">Account </span><span className="text-foreground">…{row.account_last4}</span></dd>
            </>
          )}
        </dl>

        {chase && (
          <div className="flex items-center gap-4 mt-1.5 text-xs flex-wrap">
            {row.contact_email ? (
              <a className="inline-flex items-center gap-1 text-primary hover:underline" href={`mailto:${row.contact_email}`}>
                <Mail className="w-3 h-3" /> {row.contact_email}
              </a>
            ) : (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Mail className="w-3 h-3" /> No email on file
              </span>
            )}
            {row.contact_phone ? (
              <a className="inline-flex items-center gap-1 text-primary hover:underline" href={`tel:${row.contact_phone}`}>
                <Phone className="w-3 h-3" /> {row.contact_phone}
              </a>
            ) : (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Phone className="w-3 h-3" /> No phone on file
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
        {!pending && (
          <Button variant="outline" size="sm" disabled={busy} onClick={onSubmit}>
            <Send className="w-3.5 h-3.5 mr-1.5" />
            Mark Submitted
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={onApprove}>
          <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
          Mark Approved
        </Button>
      </div>
    </li>
  );
}

/**
 * Optional banking details captured at the moment of submission. Every field
 * may be left blank; a blank field is simply not written, so nothing already
 * on the record is wiped. The last-4 is validated here so the operator sees the
 * problem next to the field rather than in a toast after a round trip.
 */
function MarkSubmittedDialog({ row, busy, onClose, onConfirm }) {
  const [bankName, setBankName] = useState("");
  const [last4, setLast4] = useState("");
  const [payeeName, setPayeeName] = useState("");

  // Reset the fields for each new row, seeded with what is already on file.
  const rowKey = row ? achPairKey(row.staff_id, row.llc_id) : null;
  const [seededFor, setSeededFor] = useState(null);
  if (row && seededFor !== rowKey) {
    setSeededFor(rowKey);
    setBankName(row.enrollment?.bank_name || "");
    // Seed only from THIS company's record. The RPC's account_last4 is the
    // last-4 known at any other company; pre-filling it here would write it
    // against this company as though the operator had confirmed it.
    setLast4(row.enrollment?.account_last4 || "");
    setPayeeName(row.enrollment?.payee_name_at_bank || "");
  }

  const last4Trimmed = last4.trim();
  const last4Invalid = last4Trimmed !== "" && !isValidLast4(last4Trimmed);

  return (
    <Dialog open={Boolean(row)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Mark submitted to the bank</DialogTitle>
          <DialogDescription>
            {row ? (
              <>
                <strong>{row.worker}</strong> at <strong>{row.llc_name}</strong>. Today's date
                is recorded as the submission date. Banking details are optional.
              </>
            ) : null}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="ach-bank-name">Bank name</Label>
            <Input
              id="ach-bank-name"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="Optional"
              disabled={busy}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ach-last4">Account last 4</Label>
            <Input
              id="ach-last4"
              inputMode="numeric"
              maxLength={4}
              value={last4}
              onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))}
              placeholder="Optional — exactly 4 digits"
              disabled={busy}
              aria-invalid={last4Invalid}
            />
            {last4Invalid && (
              <p className="text-xs text-red-700">Must be exactly four digits, or left blank.</p>
            )}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ach-payee-name">Payee name at bank</Label>
            <Input
              id="ach-payee-name"
              value={payeeName}
              onChange={(e) => setPayeeName(e.target.value)}
              placeholder="Optional"
              disabled={busy}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button
            disabled={busy || last4Invalid}
            onClick={() => onConfirm({
              bank_name: bankName,
              account_last4: last4Trimmed,
              payee_name_at_bank: payeeName,
            })}
          >
            <Send className="w-3.5 h-3.5 mr-1.5" />
            Mark Submitted
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Mark Approved, with the one thing worth capturing at that moment: the payee
 * name exactly as the bank's list shows it. The operator has the bank portal
 * open when they press this, which is the only time the question can actually
 * be answered — the payment dialog later can only warn. Optional; a blank is
 * not written, so approving never wipes a name captured at submission.
 */
function MarkApprovedDialog({ row, busy, onClose, onConfirm }) {
  const [payeeName, setPayeeName] = useState("");

  // Reset for each new row, seeded with what this company's record already says.
  const rowKey = row ? achPairKey(row.staff_id, row.llc_id) : null;
  const [seededFor, setSeededFor] = useState(null);
  if (row && seededFor !== rowKey) {
    setSeededFor(rowKey);
    setPayeeName(row.enrollment?.payee_name_at_bank || "");
  }

  return (
    <Dialog open={Boolean(row)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Mark approved by the bank</DialogTitle>
          <DialogDescription>
            {row ? (
              <>
                <strong>{row.worker}</strong> at <strong>{row.llc_name}</strong>. Today's date
                is recorded as the approval date and the payee becomes active for ACH.
              </>
            ) : null}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-1.5">
          <Label htmlFor="ach-approved-payee-name">Payee name as it reads at the bank</Label>
          <Input
            id="ach-approved-payee-name"
            value={payeeName}
            onChange={(e) => setPayeeName(e.target.value)}
            placeholder="Optional"
            disabled={busy}
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            Copy it exactly, including the order and any misspelling — this is what appears on the statement.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button
            disabled={busy}
            onClick={() => onConfirm({ payee_name_at_bank: payeeName })}
          >
            <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
            Mark Approved
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
