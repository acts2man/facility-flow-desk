import React, { useMemo, useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { MultiSelect } from "@/components/ui/multi-select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import RecordPaymentDialog from "@/components/payments/RecordPaymentDialog";
import DayConfirmationSummary from "@/components/payroll/DayConfirmationSummary";
import { payoutKeys } from "@/lib/payoutQueries";
import { getPayoutPreview } from "@/lib/schedulingData";
import { getStaffOverrides, getStaffDepositHolders, getLlcs } from "@/lib/paymentsData";
import { exportCSV } from "@/lib/reportExporters";
import {
  overrideMap, overrideExplanation, llcNamer, homeList,
  depositHolderMap, depositHolderExplanation, depositHolderCsvCells, DEPOSIT_CSV_HEADERS,
} from "@/lib/paymentDecisions";
import { OverrideNote, DepositHolderNote, DepositHolderBadge } from "@/components/payments/PaymentContextNotes";
import { rowConfirmationTone, isReportOnlyRow } from "@/lib/payoutDayConfirmation";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const prettyMethod = (m) =>
  m ? m.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "—";

// worked_at is "H23 (LLC-0001)" or a ", "-joined list when a worker covered more
// than one home for the same paying LLC. Split into individual home tokens for
// the Home filter (FIX 5) — a row matches when ANY of its homes is selected.
function homeTokens(workedAt) {
  return String(workedAt || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// The confirmation badge. It is NOT day_source any more.
//
// day_source answers "where did this row's counted days come from?", and that
// turned out to be the wrong question in both directions. A pay period still in
// flight has scheduled days that have not happened yet — they cannot have a
// timecard, and they dragged 454 of 524 days to "Mixed", which made the whole
// screen read as untrustworthy. Meanwhile a day whose timecard exists but is
// still PENDING is in neither branch of the function's union, so it vanished
// from the count and left the row reading "Confirmed" while it was open.
//
// open_days answers the question the operator is actually asking: is there a
// day in this period, at a home this company pays for, that has ALREADY PASSED
// and still has no approved or paid timecard? Zero means Confirmed, whatever
// the counted days were sourced from. It is the same test the Payments screen
// uses for its "Not ready" chip, so the two screens cannot disagree.
//
// day_source is still shown, as the Source column, because "these amounts are
// projected off the board" is genuinely different information from "something
// is still open" — and get_payout_runs still reads it.
function confirmState(row) {
  const open = Number(row?.open_days) || 0;
  if (open > 0) return row?.day_source === "schedule" ? "projected" : "mixed";
  return "confirmed";
}

const CONFIRM_META = {
  confirmed: {
    label: "Ready to pay",
    cls: "bg-green-100 text-green-800 border-green-300 dark:bg-green-950 dark:text-green-300",
  },
  projected: {
    label: "Nothing approved yet",
    cls: "bg-amber-100 text-amber-800 border-amber-400 dark:bg-amber-950 dark:text-amber-300",
  },
  mixed: {
    label: "Missing a report",
    cls: "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300",
  },
};

// Where a row's counted days came from — the Source COLUMN, unchanged.
const DAY_SOURCE_META = {
  timecard: {
    label: "Confirmed",
    cls: "bg-green-100 text-green-800 border-green-300 dark:bg-green-950 dark:text-green-300",
  },
  schedule: {
    label: "Projected",
    cls: "bg-amber-100 text-amber-800 border-amber-400 dark:bg-amber-950 dark:text-amber-300",
  },
  mixed: {
    label: "Mixed",
    cls: "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300",
  },
};

function DaySourceBadge({ source }) {
  const meta = DAY_SOURCE_META[source] || DAY_SOURCE_META.schedule;
  return (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.cls}`}>
      {meta.label}
    </span>
  );
}

const fmtDate = (iso) => {
  if (!iso) return "";
  const [y, m, d] = String(iso).split("-");
  return `${m}/${d}/${y}`;
};

// "9/8" — the compact form used inside an adjustment line, where the year is
// already established by the period the line names.
const fmtDay = (iso) => {
  if (!iso) return "";
  const [, m, d] = String(iso).split("-");
  return m ? `${Number(m)}/${Number(d)}` : String(iso);
};

const signed = (v) => `${Number(v) < 0 ? "−" : "+"}${money(Math.abs(Number(v) || 0))}`;

/**
 * The adjustments behind a row's total, each with the day it is FOR.
 *
 * A single signed figure cannot be checked by anybody — "−$26.96" against a
 * fortnight names no ride and no day. adjustment_lines carries the rows the
 * total is made of, and service_date is the half that makes them checkable.
 * Null service_date is the norm on older rows and simply prints nothing.
 */
/** The same lines the tooltip shows, flattened for one CSV cell. */
function adjustmentDetailText(row) {
  const lines = Array.isArray(row?.adjustment_lines) ? row.adjustment_lines : [];
  return lines
    .map((a) => [signed(a.amount), a.service_date ? fmtDay(a.service_date) : null, a.description]
      .filter(Boolean).join(" "))
    .join(" | ");
}

function AdjustmentsCell({ row }) {
  const lines = Array.isArray(row?.adjustment_lines) ? row.adjustment_lines : [];
  const text = money(row.adjustments);
  if (!lines.length) return <span>{text}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help underline decoration-dotted underline-offset-2">{text}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm">
        <p className="font-semibold">
          {lines.length} adjustment{lines.length === 1 ? "" : "s"}
        </p>
        <ul className="mt-1 space-y-0.5">
          {lines.map((a) => (
            <li key={a.id} className="flex gap-1.5">
              <span className="tabular-nums font-medium">{signed(a.amount)}</span>
              {a.service_date && <span className="tabular-nums">{fmtDay(a.service_date)}</span>}
              <span>{a.description}</span>
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

// The confirmation badge, with the open days NAMED on hover. "2 days open"
// leaves the operator to go hunting; the dates tell them where to look.
function ConfirmBadge({ row }) {
  const state = confirmState(row);
  const meta = CONFIRM_META[state];
  const chip = (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.cls}`}>
      {meta.label}
    </span>
  );
  if (state === "confirmed") return chip;
  const dates = (row.open_dates || []).map(fmtDate).filter(Boolean);
  return (
    <Tooltip>
      <TooltipTrigger asChild><span className="cursor-help">{chip}</span></TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <p className="font-semibold">
          {row.open_days} scheduled day{row.open_days === 1 ? "" : "s"} already past with no approved
          timecard:
        </p>
        <p>{dates.join(", ") || "—"}</p>
      </TooltipContent>
    </Tooltip>
  );
}

// One header-cell dropdown filter. Same MultiSelect the LLC and Home filters
// already use — empty selection means "all" — just rendered inside the header
// row instead of above the table, so the control sits on the column it filters.
function ColumnFilter({ label, options, value, onChange }) {
  return (
    <MultiSelect
      options={options}
      value={value}
      onChange={onChange}
      allLabel={label}
      className="mt-1 h-7 w-full min-w-[110px] px-2 text-xs font-normal"
    />
  );
}

/**
 * Payout preview (step 6). Renders get_period_payout_preview() grouped by
 * paying LLC with per-LLC subtotals and a grand total, flags rate_missing rows,
 * badges paying-LLC overrides, and exports exactly this table to CSV.
 *
 * FIX 5 — multi-select LLC + Home filters; subtotals recalc to the selection.
 * FIX 6 — each row is badged by day_source and a header summary reports how many
 *          days are timecard-confirmed vs projected from the schedule.
 *
 * The Confirmed badge now reads open_days, not day_source — see confirmState
 * above for why. Worker, Worked At, Source and Pay Method carry dropdown
 * filters in the HEADER ROW, using the same MultiSelect ("all" = empty
 * selection) the LLC and Home filters already used, so there is one filter
 * pattern on this screen rather than two. The paying-LLC filter stays in the
 * toolbar because paying LLC is the GROUP HEADING here, not a column — there is
 * no header cell to hang it on.
 *
 * Each row can open RecordPaymentDialog prefilled, so a payout can be recorded
 * from the screen the operator is already reading it on.
 */
export default function PayoutPreviewPanel({ period, llcLabelFor = (x) => x }) {
  const enabled = !!period?.period_start && !!period?.period_end;
  const q = useQuery({
    // Keyed under the shared payout root, so recording a payment anywhere
    // refetches this grid — Pene Rokovada's $380 row stayed on this screen
    // after her $260 payment because this key was refreshed only by a handler
    // on this screen, and only for the keys it remembered.
    queryKey: payoutKeys.preview(period?.period_start, period?.period_end),
    queryFn: () => getPayoutPreview(period.period_start, period.period_end),
    enabled,
  });

  const rows = q.data || [];

  // DEFECT 4 — which workers carry a paying-company override, read from staff
  // directly. The old badge compared an "(LLC-xxxx)" token in worked_at with
  // paying_llc; live worked_at is the home's NAME and carries no such token, so
  // the badge never rendered and Sera Nakalevu's Golden Legacy row under Vita
  // Bella homes read as an error.
  const overridesQ = useQuery({ queryKey: ["staff-overrides"], queryFn: getStaffOverrides, staleTime: 5 * 60 * 1000 });
  const overrides = useMemo(() => overrideMap(overridesQ.data || []), [overridesQ.data]);
  const llcQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000 });
  const llcNameFor = useMemo(() => llcNamer(llcQ.data || []), [llcQ.data]);
  // Workers deposited into ANOTHER PERSON'S account (a spouse, say). The bank
  // payee reads as that person; without the note it looks like a mis-payment.
  const depositQ = useQuery({ queryKey: ["staff-deposit-holders"], queryFn: () => getStaffDepositHolders(), staleTime: 5 * 60 * 1000 });
  const depositHolders = useMemo(() => depositHolderMap(depositQ.data || []), [depositQ.data]);

  // DEFECT 3 — a worker with days at MORE THAN ONE paying company this period.
  // Keyed by worker, listing every company with days, so each of their rows
  // can name the other. Read off the preview itself: it already has one row
  // per (worker, paying company).
  //
  // A REPORT-ONLY row is excluded alongside a supplemental one. Those are the
  // zero-money rows this branch adds for a worker whose whole period at a
  // company is unapproved reports; counting one would tell the operator
  // "2 payments owed" when the second company owes nothing at all. Excluded by
  // isReportOnlyRow rather than by `days > 0`, because a worker CAN legitimately
  // have 0 days and still be owed an adjustment at that company.
  const companiesByWorker = useMemo(() => {
    const m = new Map();
    rows.forEach((r) => {
      if (r.supplemental || isReportOnlyRow(r)) return;
      const id = r.out_staff_id || r.staff_id;
      if (!m.has(id)) m.set(id, []);
      m.get(id).push({ llc: r.paying_llc, days: Number(r.days) || 0 });
    });
    return m;
  }, [rows]);

  // ── Filters (FIX 5) ─────────────────────────────────────────────────────────
  const [llcSel, setLlcSel] = useState([]);   // selected paying_llc codes; [] = all
  const [homeSel, setHomeSel] = useState([]); // selected home tokens; [] = all
  // Header-row column filters. Same shape as the two above: [] means "all".
  const [workerSel, setWorkerSel] = useState([]);
  const [sourceSel, setSourceSel] = useState([]);
  const [methodSel, setMethodSel] = useState([]);
  const [confirmedOnly, setConfirmedOnly] = useState(false);
  const [paymentRow, setPaymentRow] = useState(null);
  // Reset the filters whenever the period changes so a stale selection can't hide
  // the new period's rows.
  useEffect(() => {
    setLlcSel([]); setHomeSel([]); setWorkerSel([]); setSourceSel([]);
    setMethodSel([]); setConfirmedOnly(false);
  }, [period?.period_start, period?.period_end]);

  const llcOptions = useMemo(() => {
    const seen = new Map();
    rows.forEach((r) => { if (r.paying_llc && !seen.has(r.paying_llc)) seen.set(r.paying_llc, llcLabelFor(r.paying_llc)); });
    return Array.from(seen, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [rows, llcLabelFor]);

  const homeOptions = useMemo(() => {
    const seen = new Set();
    rows.forEach((r) => homeTokens(r.worked_at).forEach((t) => seen.add(t)));
    return Array.from(seen).sort().map((t) => ({ value: t, label: t }));
  }, [rows]);

  const workerOptions = useMemo(() => {
    const seen = new Set();
    rows.forEach((r) => { if (r.worker) seen.add(r.worker); });
    return Array.from(seen).sort().map((w) => ({ value: w, label: w }));
  }, [rows]);

  const sourceOptions = useMemo(() => {
    const seen = new Set();
    rows.forEach((r) => { if (r.day_source) seen.add(r.day_source); });
    return Array.from(seen).sort()
      .map((v) => ({ value: v, label: DAY_SOURCE_META[v]?.label || v }));
  }, [rows]);

  const methodOptions = useMemo(() => {
    const seen = new Set();
    rows.forEach((r) => { if (r.payment_method) seen.add(r.payment_method); });
    return Array.from(seen).sort().map((v) => ({ value: v, label: prettyMethod(v) }));
  }, [rows]);

  const filteredRows = useMemo(() => {
    const llcSet = new Set(llcSel);
    const homeSet = new Set(homeSel);
    const workerSet = new Set(workerSel);
    const sourceSet = new Set(sourceSel);
    const methodSet = new Set(methodSel);
    return rows.filter((r) => {
      if (llcSet.size && !llcSet.has(r.paying_llc)) return false;
      if (homeSet.size && !homeTokens(r.worked_at).some((t) => homeSet.has(t))) return false;
      if (workerSet.size && !workerSet.has(r.worker)) return false;
      if (sourceSet.size && !sourceSet.has(r.day_source)) return false;
      if (methodSet.size && !methodSet.has(r.payment_method)) return false;
      if (confirmedOnly && confirmState(r) !== "confirmed") return false;
      return true;
    });
  }, [rows, llcSel, homeSel, workerSel, sourceSel, methodSel, confirmedOnly]);

  const filtersActive = llcSel.length > 0 || homeSel.length > 0 || workerSel.length > 0
    || sourceSel.length > 0 || methodSel.length > 0 || confirmedOnly;

  const clearFilters = () => {
    setLlcSel([]); setHomeSel([]); setWorkerSel([]); setSourceSel([]);
    setMethodSel([]); setConfirmedOnly(false);
  };

  // Group filtered rows by paying_llc, preserving first-seen order. Subtotals and
  // the grand total are computed from the FILTERED set (FIX 5).
  const groups = useMemo(() => {
    const map = new Map();
    filteredRows.forEach((r) => {
      const key = r.paying_llc || "—";
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    });
    const out = [];
    for (const [llc, list] of map.entries()) {
      const subtotal = list.reduce(
        (acc, r) => {
          acc.gross += Number(r.gross) || 0;
          acc.loan += Number(r.loan_deduction) || 0;
          acc.adj += Number(r.adjustments) || 0;
          acc.net += Number(r.net_payout) || 0;
          return acc;
        },
        { gross: 0, loan: 0, adj: 0, net: 0 },
      );
      out.push({ llc, label: llcLabelFor(llc), list, subtotal });
    }
    return out;
  }, [filteredRows, llcLabelFor]);

  const grand = useMemo(
    () =>
      groups.reduce(
        (acc, g) => {
          acc.gross += g.subtotal.gross;
          acc.loan += g.subtotal.loan;
          acc.adj += g.subtotal.adj;
          acc.net += g.subtotal.net;
          return acc;
        },
        { gross: 0, loan: 0, adj: 0, net: 0 },
      ),
    [groups],
  );

  const missingCount = filteredRows.filter((r) => r.rate_missing).length;

  // Unapplied adjustments from an earlier period, or for somebody with no days
  // at all. They are on this screen so they stop being invisible; they are
  // counted apart from the worker total so nobody reads them as this period's
  // payroll growing.
  const supplementalStats = useMemo(() => {
    const rowsS = filteredRows.filter((r) => r.supplemental);
    return {
      count: rowsS.length,
      total: rowsS.reduce((acc, r) => acc + (Number(r.net_payout) || 0), 0),
    };
  }, [filteredRows]);

  const handleExport = () => {
    // The export mirrors the table, so it carries the Status column and the open
    // dates behind it. A CSV that says "Mixed" without naming which days are
    // open sends the reader straight back to the screen.
    const headers = [
      "Paying LLC", "Worker", "Worked At", "Days", "Day Source", "Status",
      "Open Days", "Approved Days", "Unconfirmed Days", "Awaiting Approval",
      "Rate", "Gross", "Advance", "Adjustments", "Net", "Pay Method", "Flag",
      // A supplemental line looks like a data error in a spreadsheet — a worker
      // with no days and an amount — unless the export says what it is and
      // which period the money came from.
      "Adjustment Detail", "Supplemental Note",
      // Whose bank account the deposit goes into, when it is not the worker's.
      // Last 4 only — a full account number is never stored.
      ...DEPOSIT_CSV_HEADERS,
    ];
    const out = [];
    groups.forEach((g) => {
      g.list.forEach((r) => {
        const supp = !!r.supplemental;
        // A report-only row exported as "Confirmed" with 0 days would read as a
        // worker who simply did not work. It is the opposite: a worker whose
        // reports are all stuck, being paid nothing.
        const reportOnly = isReportOnlyRow(r);
        out.push([
          g.label,
          r.worker || "",
          supp || reportOnly ? "(no days this period)" : (r.worked_at || ""),
          supp || reportOnly ? "" : (r.days ?? ""),
          supp || reportOnly ? "" : (DAY_SOURCE_META[r.day_source]?.label || r.day_source || ""),
          supp ? "Supplemental" : reportOnly ? "Nothing payable" : CONFIRM_META[confirmState(r)].label,
          (r.open_dates || []).map(fmtDate).join(" ") || "",
          supp ? "" : (r.approved_days ?? ""),
          supp ? "" : (r.unconfirmed_days ?? ""),
          supp ? "" : (r.unapproved_days ?? ""),
          supp || reportOnly ? "" : (r.rate ?? ""),
          supp || reportOnly ? "" : (Number(r.gross) || 0),
          supp || reportOnly ? "" : (Number(r.loan_deduction) || 0),
          Number(r.adjustments) || 0,
          Number(r.net_payout) || 0,
          prettyMethod(r.payment_method),
          r.rate_missing ? "NO PAY RATE" : "",
          adjustmentDetailText(r),
          r.supplemental_note || "",
          ...depositHolderCsvCells(depositHolders.get(r.out_staff_id || r.staff_id)),
        ]);
      });
      out.push([`${g.label} subtotal`, "", "", "", "", "", "", "", "", "", "", g.subtotal.gross, g.subtotal.loan, g.subtotal.adj, g.subtotal.net, "", "", "", "", "", ""]);
    });
    out.push(["GRAND TOTAL", "", "", "", "", "", "", "", "", "", "", grand.gross, grand.loan, grand.adj, grand.net, "", "", "", "", "", ""]);
    exportCSV({
      filename: `payout_preview_${period.period_start}_to_${period.period_end}`,
      headers,
      rows: out,
    });
  };

  if (q.isLoading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading payout preview…
      </div>
    );
  }
  if (q.error) {
    console.error("[Scheduling] payout preview error", q.error);
    return (
      <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
        Failed to load payout preview: {q.error.message || String(q.error)}
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={150}>
    <div className="space-y-3">
      {/* The day-confirmation header. Total days, how many carry a signed and
          approved time report, how many are unconfirmed and how many are still
          waiting on an approval — then the days themselves, each naming the
          worker, the home and the date.

          This REPLACES the old confirmed-vs-projected strip. That strip
          bucketed the same days by open_days and reported a percentage, which
          answered a weaker version of the same question and could read
          differently from these counts on the same period. open_days has not
          gone anywhere: it is still what the per-row Confirmed badge and its
          tooltip show, and what the Payments screen reads. */}
      <DayConfirmationSummary rows={filteredRows} />

      {/* FIX 5 — LLC + Home multi-select filters. */}
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label className="text-xs">LLC</Label>
          <MultiSelect
            options={llcOptions}
            value={llcSel}
            onChange={setLlcSel}
            allLabel="All LLCs"
            className="w-[200px]"
          />
        </div>
        <div>
          <Label className="text-xs">Home</Label>
          <MultiSelect
            options={homeOptions}
            value={homeSel}
            onChange={setHomeSel}
            allLabel="All homes"
            className="w-[200px]"
          />
        </div>
        <label className="flex cursor-pointer items-center gap-2 pb-2 text-sm">
          <Checkbox checked={confirmedOnly} onCheckedChange={(v) => setConfirmedOnly(!!v)} />
          Confirmed only
        </label>
        {filtersActive && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="text-sm text-muted-foreground">
          {filteredRows.length} worker{filteredRows.length === 1 ? "" : "s"}
          {filtersActive ? ` of ${rows.length}` : ""} · {filtersActive ? "filtered " : "grand "}total{" "}
          <span className="font-semibold text-foreground">{money(grand.net)}</span>
        </div>
        {missingCount > 0 && (
          <span className="flex items-center gap-1 rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">
            <AlertTriangle className="h-3.5 w-3.5" />
            {missingCount} missing pay rate
          </span>
        )}
        {/* Named separately from the worker count, because these are not
            workers this period paid — they are money an earlier period left
            behind, and a payout run will not carry them. */}
        {supplementalStats.count > 0 && (
          <span className="flex items-center gap-1 rounded border border-sky-300 bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-800 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-300">
            {supplementalStats.count} supplemental line{supplementalStats.count === 1 ? "" : "s"} ·{" "}
            {money(supplementalStats.total)} not carried by a run
          </span>
        )}
        <Button className="ml-auto" variant="outline" size="sm" onClick={handleExport} disabled={!filteredRows.length}>
          <Download className="mr-2 h-4 w-4" /> Export CSV
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-muted/60 text-left align-top">
              <th className="p-2">
                Worker
                <ColumnFilter label="All workers" options={workerOptions}
                  value={workerSel} onChange={setWorkerSel} />
              </th>
              <th className="p-2">
                Worked At
                <ColumnFilter label="All homes" options={homeOptions}
                  value={homeSel} onChange={setHomeSel} />
              </th>
              <th className="p-2 text-right">Days</th>
              <th className="p-2">
                Source
                <ColumnFilter label="All sources" options={sourceOptions}
                  value={sourceSel} onChange={setSourceSel} />
              </th>
              <th className="p-2">Status</th>
              <th className="p-2 text-right">Rate</th>
              <th className="p-2 text-right">Gross</th>
              <th className="p-2 text-right">Advance</th>
              <th className="p-2 text-right">Adjustments</th>
              <th className="p-2 text-right">Net</th>
              <th className="p-2">
                Pay Method
                <ColumnFilter label="All methods" options={methodOptions}
                  value={methodSel} onChange={setMethodSel} />
              </th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <React.Fragment key={g.llc}>
                <tr className="bg-muted/40">
                  <td colSpan={12} className="p-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {g.label} <span className="font-normal normal-case">({g.llc})</span>
                  </td>
                </tr>
                {g.list.map((r, i) => {
                  const staffKey = r.out_staff_id || r.staff_id;
                  const overrideLlc = overrides.get(staffKey) || null;
                  const overridden = !!overrideLlc && overrideLlc === r.paying_llc;
                  const deposit = depositHolders.get(staffKey) || null;
                  const otherCompanies = (companiesByWorker.get(staffKey) || []).filter((c) => c.llc !== r.paying_llc);
                  const supp = !!r.supplemental;
                  // Red for a day the board invented; amber for one whose
                  // report is filed and waiting. Both pay nothing when the
                  // approved-report rule is on, and the second pays nothing
                  // TODAY either — see payoutDayConfirmation.js.
                  const tone = rowConfirmationTone(r);
                  // A worker with nothing but unapproved reports. Zero days,
                  // zero money, no home — it is on the screen to be SEEN, and
                  // rendering it as a $0.00 payable would invite somebody to
                  // pay it.
                  const reportOnly = isReportOnlyRow(r);
                  return (
                    <tr
                      key={`${r.out_staff_id || r.staff_id}-${r.paying_llc}-${supp ? "s" : "n"}-${i}`}
                      className={`border-t border-border ${
                        r.rate_missing ? "bg-red-50 text-red-800"
                          : supp ? "bg-sky-50/70 dark:bg-sky-950/20"
                            : tone === "unconfirmed" ? "bg-red-50/70 dark:bg-red-950/20"
                              : tone === "unapproved" ? "bg-amber-50/70 dark:bg-amber-950/20" : ""
                      }`}
                    >
                      <td className="p-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="font-medium">{r.worker}</span>
                          <DepositHolderBadge info={deposit} />
                        </div>
                        {r.aka && <div className="text-xs text-muted-foreground">aka {r.aka}</div>}
                        {/* Deposit into another person's account — same blue
                            as the paying-company override, under the name. */}
                        {deposit && (
                          <div className="mt-0.5 max-w-xs">
                            <DepositHolderNote compact text={depositHolderExplanation({
                              workerName: r.worker, holderName: deposit.holderName,
                              last4: deposit.last4, note: deposit.note,
                            })} />
                          </div>
                        )}
                        {r.rate_missing && (
                          <div className="text-xs font-medium text-red-700">
                            No pay rate set — cannot pay
                          </div>
                        )}
                        {/* The whole reason this row exists. Without the note it
                            reads as a worker with no days and a mystery amount. */}
                        {supp && r.supplemental_note && (
                          <div className="text-xs text-sky-800 dark:text-sky-300">{r.supplemental_note}</div>
                        )}
                        {/* #754 DEFECT 3 — the other half, named where this half
                            is. Sky: this is about WHO PAYS, not about the days. */}
                        {!supp && otherCompanies.length > 0 && (
                          <div className="text-xs font-medium text-sky-800 dark:text-sky-300">
                            Also paid by {otherCompanies.map((c) => `${llcLabelFor(c.llc)} (${c.days} day${c.days === 1 ? "" : "s"})`).join(", ")} this period
                            — {otherCompanies.length + 1} payments owed, one per company.
                          </div>
                        )}
                        {/* What is BEHIND the days on this row. A different
                            question from the one above, and coloured apart from
                            it: red for a day the board invented, amber for one
                            whose report is filed and waiting. Both can be true
                            of a worker who is also paid by another company. */}
                        {!supp && Number(r.unconfirmed_days) > 0 && (
                          <div className="text-xs font-medium text-red-700 dark:text-red-400">
                            {r.unconfirmed_days} day{Number(r.unconfirmed_days) === 1 ? "" : "s"} on the schedule with no time
                            report — not in this amount
                          </div>
                        )}
                        {!supp && Number(r.unapproved_days) > 0 && (
                          <div className="text-xs font-medium text-amber-700 dark:text-amber-400">
                            {r.unapproved_days} time report{Number(r.unapproved_days) === 1 ? "" : "s"} waiting on
                            approval — not in this amount yet
                          </div>
                        )}
                      </td>
                      <td className="p-2">
                        {supp || reportOnly ? (
                          <span className="text-xs text-muted-foreground">No days this period</span>
                        ) : (
                          <div>
                            <div className="flex items-center gap-1">
                              {r.worked_at}
                              {overridden && (
                                <Badge variant="secondary" className="text-[10px]">
                                  Paid by {llcLabelFor(r.paying_llc)}
                                </Badge>
                              )}
                            </div>
                            {/* DEFECT 4 — said in place, for the four workers it applies to. */}
                            {overridden && (
                              <div className="mt-0.5 max-w-xs">
                                <OverrideNote compact text={overrideExplanation({
                                  workerName: r.worker, overrideLlcId: overrideLlc,
                                  llcLabelFor: llcNameFor, homes: homeList(r.worked_at),
                                })} />
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="p-2 text-right">{supp || reportOnly ? "—" : r.days}</td>
                      {/* No days, no day source. A "Projected" badge on a row
                          with nothing projected would be a false signal. */}
                      <td className="p-2">{supp || reportOnly ? "—" : <DaySourceBadge source={r.day_source} />}</td>
                      <td className="p-2">
                        {supp ? (
                          <span className="inline-flex items-center rounded border border-sky-300 bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-300">
                            Supplemental
                          </span>
                        ) : reportOnly ? (
                          <span className="inline-flex items-center rounded border border-amber-400 bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300">
                            Nothing payable
                          </span>
                        ) : (
                          <ConfirmBadge row={r} />
                        )}
                      </td>
                      <td className="p-2 text-right">{supp || reportOnly || r.rate_missing ? "—" : money(r.rate)}</td>
                      <td className="p-2 text-right">{supp || reportOnly ? "—" : money(r.gross)}</td>
                      <td className="p-2 text-right">{supp || reportOnly ? "—" : money(r.loan_deduction)}</td>
                      <td className="p-2 text-right"><AdjustmentsCell row={r} /></td>
                      <td className="p-2 text-right font-medium">{reportOnly ? "—" : money(r.net_payout)}</td>
                      <td className="p-2">{prettyMethod(r.payment_method)}</td>
                      <td className="p-2 text-right">
                        {/* Prefilled from this row, but the amount is NOT taken on
                            trust: the dialog dry-runs it through Postgres and the
                            operator confirms the net the database computed.
                            A SUPPLEMENTAL line carries NO period: its money
                            belongs to an earlier fortnight, and handing this
                            period's dates to the RPC would mark this period's
                            approved timecards paid on the back of a $26 refund. */}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={r.rate_missing || reportOnly}
                          onClick={() => setPaymentRow({
                            staff_id: r.out_staff_id || r.staff_id,
                            worker: r.worker,
                            llc_id: r.paying_llc,
                            period_start: supp ? null : period?.period_start,
                            period_end: supp ? null : period?.period_end,
                            gross: supp ? 0 : r.gross,
                            payment_method: r.payment_method,
                          })}
                        >
                          Record payment
                        </Button>
                      </td>
                    </tr>
                  );
                })}
                <tr className="border-t border-border bg-muted/20 font-medium">
                  <td className="p-2" colSpan={6}>{g.label} subtotal</td>
                  <td className="p-2 text-right">{money(g.subtotal.gross)}</td>
                  <td className="p-2 text-right">{money(g.subtotal.loan)}</td>
                  <td className="p-2 text-right">{money(g.subtotal.adj)}</td>
                  <td className="p-2 text-right">{money(g.subtotal.net)}</td>
                  <td className="p-2" colSpan={2} />
                </tr>
              </React.Fragment>
            ))}
            {filteredRows.length === 0 && (
              <tr>
                <td colSpan={12} className="p-6 text-center text-muted-foreground">
                  {rows.length === 0 ? "No payout rows for this period." : "No rows match the current filters."}
                </td>
              </tr>
            )}
          </tbody>
          {filteredRows.length > 0 && (
            <tfoot>
              <tr className="border-t-2 border-border bg-muted/60 font-semibold">
                <td className="p-2" colSpan={6}>Grand total</td>
                <td className="p-2 text-right">{money(grand.gross)}</td>
                <td className="p-2 text-right">{money(grand.loan)}</td>
                <td className="p-2 text-right">{money(grand.adj)}</td>
                <td className="p-2 text-right">{money(grand.net)}</td>
                <td className="p-2" colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {paymentRow && (
        <RecordPaymentDialog
          row={paymentRow}
          onClose={() => setPaymentRow(null)}
          // The preview is derived from approved timecards and unapplied
          // adjustments, both of which the payment just changed. The record
          // mutation's onSuccess refetches this grid — and every other list
          // of who is owed — before onRecorded fires, so nothing is
          // invalidated here (src/hooks/usePayoutMutations.js).
        />
      )}
    </div>
    </TooltipProvider>
  );
}
