import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Receipt, ExternalLink } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { getStaffPayoutEntries } from "@/lib/payoutRunsData";
import { getLlcs, getStaffDepositHolders } from "@/lib/paymentsData";
import { paymentMethodLabel, payoutRunStateLabel, isLegacyBatchStatus } from "@/lib/payoutRunState";
import { llcNamer, overrideExplanation, depositHolderMap, depositHolderExplanation } from "@/lib/paymentDecisions";
import { OverrideNote, DepositHolderNote } from "@/components/payments/PaymentContextNotes";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const signedMoney = (v) =>
  `${Number(v) < 0 ? "−" : "+"}$${Math.abs(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "Sep 8" — the day an adjustment is FOR, from the date string, never a Date. */
const fmtServiceDate = (iso) => {
  if (!iso) return "";
  const [Y, M, D] = String(iso).split("-").map(Number);
  if (!Y || !M || !D) return String(iso);
  return new Date(Date.UTC(Y, M - 1, D, 12))
    .toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
};

/**
 * The adjustments behind one line's total, each with the day it is for.
 *
 * This is a statement a contractor may be shown. "Adjustments −$26.96" is not
 * an explanation of anything; "Lyft/Uber ride · Sep 8 · −$26.96" is. Rows
 * written before service_date existed carry none and print the description
 * alone, which is exactly what the statement said before.
 */
function AdjustmentsCell({ lines, total }) {
  const list = Array.isArray(lines) ? lines : [];
  const text = money(total);
  if (!list.length) return <span>{text}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help underline decoration-dotted underline-offset-2">{text}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm">
        <p className="font-semibold">{list.length} adjustment{list.length === 1 ? "" : "s"}</p>
        <ul className="mt-1 space-y-0.5">
          {list.map((a) => (
            <li key={a.id} className="flex gap-1.5">
              <span className="tabular-nums font-medium">{signedMoney(a.amount)}</span>
              {a.service_date && <span className="tabular-nums">{fmtServiceDate(a.service_date)}</span>}
              <span>{a.description}</span>
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

// Entries on the 703 pre-2026-07-21 batches have no payment recorded because
// those batches never recorded one. Saying "—" without saying why reads as a
// data error; it isn't.
const LEGACY_NOTE = "Paid before payment tracking existed — method and reference were never recorded.";

/**
 * Contractor Payment Statement — this worker's payout entries, newest first.
 *
 * READ-ONLY. Nothing is edited from here: a payment is recorded on the payout
 * run, which each row links to. The company is always named; a bare LLC code
 * never reaches this table.
 *
 * This is the disbursement side of the worker's money — one row per payout-run
 * line, with the period it covers, the days behind it and how it was paid. It
 * sits alongside the Payout History card, which reads the contractor payment
 * ledger and additionally covers money cut straight through the check register.
 */
export default function StaffPayoutRunsCard({ staffId, staff = null }) {
  const q = useQuery({
    queryKey: ["staff-payout-entries", staffId],
    queryFn: () => getStaffPayoutEntries(staffId),
    enabled: !!staffId,
  });
  // Company names, for the override sentence. Cached with the payments screens.
  const llcQ = useQuery({
    queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000,
    enabled: !!staff?.payout_llc_override,
  });

  const rows = useMemo(() => q.data || [], [q.data]);

  // DEFECT 4 — staff.payout_llc_override, read straight off the staff row the
  // profile already loaded. On the statement the company column would
  // otherwise disagree with the home column for four workers and read as an
  // error. The homes named are the ones on the statement's own rows.
  const overrideText = useMemo(() => {
    if (!staff?.payout_llc_override) return null;
    const homes = rows
      .filter((r) => r.llc_id === staff.payout_llc_override)
      .map((r) => r.facility_name)
      .filter(Boolean);
    return overrideExplanation({
      workerName: `${staff.first_name || ""} ${staff.last_name || ""}`.trim(),
      overrideLlcId: staff.payout_llc_override,
      llcLabelFor: llcNamer(llcQ.data || []),
      homes: [...new Set(homes)].slice(0, 3),
    })?.replace("This period's days were at", "Recent days on this statement were at") || null;
  }, [staff, rows, llcQ.data]);

  // Deposit into another person's account — read on its own (fails soft), so
  // the statement keeps working if the columns are not live yet.
  const depositQ = useQuery({
    queryKey: ["staff-deposit-holder", staffId],
    queryFn: () => getStaffDepositHolders(staffId),
    enabled: !!staffId, staleTime: 5 * 60 * 1000,
  });
  const depositText = useMemo(() => {
    const d = depositHolderMap(depositQ.data || []).get(staffId);
    if (!d) return null;
    return depositHolderExplanation({
      workerName: `${staff?.first_name || ""} ${staff?.last_name || ""}`.trim(),
      holderName: d.holderName, last4: d.last4, note: d.note,
    });
  }, [depositQ.data, staffId, staff]);

  // The vendor record every active caregiver already has. Shown, never created
  // or altered from this screen.
  const vendorName = rows.find((r) => r.vendor_name)?.vendor_name || null;

  return (
    <Card className="mb-4">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm text-muted-foreground flex items-center gap-2">
          <Receipt className="w-4 h-4" /> Contractor Payment Statement
        </CardTitle>
        {vendorName && (
          <p className="text-xs text-muted-foreground">Linked vendor record: {vendorName}</p>
        )}
        {overrideText && (
          <div className="pt-1">
            <OverrideNote text={overrideText} />
          </div>
        )}
        {depositText && (
          <div className="pt-1">
            <DepositHolderNote text={depositText} />
          </div>
        )}
      </CardHeader>
      <CardContent className="p-0">
        {q.isLoading ? (
          <p className="text-sm text-muted-foreground text-center py-6">Loading…</p>
        ) : q.error ? (
          <p className="text-sm text-red-700 text-center py-6">
            Couldn't load payout entries: {q.error.message || String(q.error)}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">
            No payout entries for this contractor.
          </p>
        ) : (
          <TooltipProvider delayDuration={150}>
          <div className="max-h-96 overflow-y-auto border-t border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Period</TableHead>
                  <TableHead>Company</TableHead>
                  <TableHead className="text-right">Days</TableHead>
                  <TableHead className="text-right">Gross</TableHead>
                  <TableHead className="text-right">Adjustments</TableHead>
                  <TableHead className="text-right">Net</TableHead>
                  <TableHead>Paid</TableHead>
                  <TableHead>Run</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const legacy = isLegacyBatchStatus(r.batch_status);
                  return (
                    <TableRow key={r.entry_id}>
                      <TableCell className="text-sm whitespace-nowrap">
                        {r.period_start} – {r.period_end}
                      </TableCell>
                      {/* Company BY NAME. llc_name falls back to the code only
                          when the llc row itself is missing. */}
                      <TableCell className="text-sm">{r.llc_name}</TableCell>
                      <TableCell className="text-sm text-right tabular-nums">{r.days_worked ?? "—"}</TableCell>
                      <TableCell className="text-sm text-right tabular-nums">{money(r.gross_disbursement)}</TableCell>
                      <TableCell className="text-sm text-right tabular-nums">
                        <AdjustmentsCell lines={r.adjustment_lines} total={r.adjustments_total} />
                      </TableCell>
                      <TableCell className="text-sm text-right tabular-nums font-medium">{money(r.net_disbursement)}</TableCell>
                      <TableCell className="text-sm">
                        {r.paid_date ? (
                          <span className="whitespace-nowrap">
                            {paymentMethodLabel(r.payment_method)} · {r.paid_date}
                            {r.payment_reference ? ` · ${r.payment_reference}` : ""}
                            <span className="ml-1 text-muted-foreground">({r.payment_status})</span>
                          </span>
                        ) : legacy ? (
                          <span className="text-muted-foreground" title={LEGACY_NOTE}>Not recorded</span>
                        ) : (
                          <span className="text-muted-foreground">Not yet paid</span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {legacy ? (
                          <span className="text-muted-foreground">{payoutRunStateLabel(r.batch_status)}</span>
                        ) : (
                          <Link
                            to={`/payout-runs?period=${r.period_start}&llc=${encodeURIComponent(r.llc_id || "")}`}
                            className="inline-flex items-center gap-1 text-primary hover:underline"
                          >
                            {payoutRunStateLabel(r.batch_status)}
                            <ExternalLink className="w-3 h-3" />
                          </Link>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          </TooltipProvider>
        )}
      </CardContent>
    </Card>
  );
}
