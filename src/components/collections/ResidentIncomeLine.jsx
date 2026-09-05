import React from "react";
import { Wallet } from "lucide-react";
import { useResidentIncome } from "@/hooks/useResidentIncome";
import { formatMonthlyIncome, incomeSourceLabel } from "@/lib/residentIncome";

/**
 * "Income: $1,214/mo (SSI)" — one read-only line, beside the name and balance.
 *
 * The collector is about to be told there is no money. This is the sentence
 * that lets them weigh that claim without opening the resident record, which is
 * the only reason resident.monthly_income_amount is recorded at all. It is
 * reference data: it sets no rate and no invoice (CLAUDE.md §3.6).
 *
 * TWO WAYS IN, ONE OF THEM FREE. Pass `resident` where a full resident row is
 * already loaded (CollectionCaseDetail has one) and this costs no request.
 * Pass only `residentId` and it fetches the four income columns — a projection,
 * not a resident row, because this renders inside a list.
 *
 * Renders NOTHING when there is no amount on file. An empty line here would
 * read as "verified: nothing", and unrecorded income is not evidence.
 */
export default function ResidentIncomeLine({ resident = null, residentId = null, className = "" }) {
  const id = resident?.id || residentId;
  const { data: fetched } = useResidentIncome(id, { enabled: !resident });
  const row = resident || fetched;

  const amountLabel = formatMonthlyIncome(row?.monthly_income_amount);
  if (!amountLabel) return null;

  const sourceLabel = incomeSourceLabel(row?.income_source);

  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`}>
      <Wallet className="w-3 h-3 text-muted-foreground" />
      Income: <strong className="text-foreground font-semibold">{amountLabel}</strong>
      {sourceLabel ? ` (${sourceLabel})` : ""}
    </span>
  );
}
