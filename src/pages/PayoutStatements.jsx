import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { zipSync } from "fflate";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FileText, Download, Printer, AlertTriangle, Archive, CalendarX, Search } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import { todayLA } from "@/lib/dateLA";
import { buildPayoutStatements, servicesDescription, pickablePayPeriods, defaultPayPeriodId } from "@/lib/payoutStatementModel";
import { renderPayoutStatementPdf, statementFileName, fmtDate } from "@/lib/payoutStatementPdf";

// ── 1099 Payout Statements ───────────────────────────────────────────────────
// Staff-only print tool: pick a person and a range, get ONE statement PDF per
// paying company (llc_id) — never two companies on one statement — each in
// that company's own template (llc.statement_template_id).
//
// READ-ONLY. Nothing here writes contractor_payment (or anything else): the
// duplicate guard's "Exclude this row" only leaves a row off the PDF.
//
// Doubly gated like /form-1099-report: PAYROLL_PATHS keeps the route out of
// reach and PayrollAccessGuard blocks the render. The rows themselves come
// from contractor_payment and vendor, whose RLS is has_finance_access(), so a
// typed URL cannot read them either.

const fmt = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const PAYMENT_COLS = "id, staff_id, vendor_id, llc_id, pay_date, period_start, period_end, days, rate, gross, net_amount, loan_deduction, status, source, taxable_1099";

// PostgREST returns at most 1,000 rows per request; page with .range().
async function fetchAllPages(build) {
  const size = 1000;
  const out = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await build().range(from, from + size - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < size) return out;
  }
}

async function getPayees() {
  const [staff, vendors] = await Promise.all([
    fetchAllPages(() => supabase.from("staff").select("id, first_name, last_name, aka_names, role, status").order("last_name")),
    fetchAllPages(() => supabase.from("vendor").select("id, name, legal_name, display_name, payment_aliases, staff_id").order("name")),
  ]);
  const vendorsByStaff = new Map();
  for (const v of vendors) {
    if (!v.staff_id) continue;
    if (!vendorsByStaff.has(v.staff_id)) vendorsByStaff.set(v.staff_id, []);
    vendorsByStaff.get(v.staff_id).push(v);
  }
  const staffIds = new Set(staff.map((s) => s.id));
  const aliasesOf = (v) => [v.display_name, v.legal_name, v.name, ...(Array.isArray(v.payment_aliases) ? v.payment_aliases : [])].filter(Boolean);
  const people = staff.map((s) => {
    const linked = vendorsByStaff.get(s.id) || [];
    return {
      key: `s:${s.id}`,
      name: `${s.first_name || ""} ${s.last_name || ""}`.trim(),
      staffId: s.id,
      vendorIds: linked.map((v) => v.id),
      role: s.role || null,
      inactive: s.status && s.status !== "active",
      aliases: [...(s.aka_names || []), ...linked.flatMap(aliasesOf)],
    };
  });
  for (const v of vendors) {
    if (v.staff_id && staffIds.has(v.staff_id)) continue;
    people.push({
      key: `v:${v.id}`,
      name: v.legal_name || v.display_name || v.name,
      staffId: null,
      vendorIds: [v.id],
      role: null,
      inactive: false,
      aliases: aliasesOf(v),
    });
  }
  return people;
}

async function getLlcsWithTemplates() {
  const full = await supabase.from("llc").select("llc_id, name, dba_name, ein, statement_template_id");
  if (!full.error) return { llcs: full.data || [], templatesLive: true };
  // The statement_template_id migration may not be deployed yet (the
  // frontend can go live first). Read without it: every company is then
  // blocked with the "assign a template" message instead of the page failing.
  const basic = await supabase.from("llc").select("llc_id, name, dba_name, ein");
  if (basic.error) throw basic.error;
  return { llcs: basic.data || [], templatesLive: false };
}

async function getPayPeriods() {
  const { data, error } = await supabase.from("pay_period").select("id, period_start, period_end, pay_date").order("period_start");
  if (error) throw error;
  return data || [];
}

async function getPersonData(person, taxYear) {
  const ors = [];
  if (person.staffId) ors.push(`staff_id.eq.${person.staffId}`);
  if (person.vendorIds.length) ors.push(`vendor_id.in.(${person.vendorIds.join(",")})`);
  const payments = await fetchAllPages(() =>
    supabase.from("contractor_payment").select(PAYMENT_COLS).or(ors.join(",")).order("pay_date").order("id"));
  let timecards = [];
  if (person.staffId) {
    // Rates come from payout_rate_at_home() — the one place a pay rate is
    // resolved (docs/PAYMENT_1099_ARCHITECTURE.md §12 rule 10). Payroll tier
    // only, like this page.
    const [rows, facilities, rates] = await Promise.all([
      fetchAllPages(() => supabase.from("timecard")
        .select("id, work_date, status, pay_days, facility_id")
        .eq("staff_id", person.staffId)
        .gte("work_date", `${taxYear - 1}-12-01`)
        .lte("work_date", `${taxYear + 1}-01-31`)
        .order("work_date").order("id")),
      fetchAllPages(() => supabase.from("facility").select("id, llc_id").order("id")),
      fetchAllPages(() => supabase.rpc("payout_rate_at_home").select("facility_id, pay_rate").eq("staff_id", person.staffId).order("facility_id")),
    ]);
    const llcOf = new Map(facilities.map((f) => [f.id, f.llc_id]));
    const rateAt = new Map(rates.map((r) => [r.facility_id, r.pay_rate == null ? null : Number(r.pay_rate)]));
    timecards = rows.map((t) => ({ ...t, llc_id: llcOf.get(t.facility_id) || null, rate: rateAt.get(t.facility_id) ?? null }));
  }
  return { payments, timecards };
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export default function PayoutStatements() {
  return (
    <PayrollAccessGuard>
      <PayoutStatementsContent />
    </PayrollAccessGuard>
  );
}

function PayoutStatementsContent() {
  const today = todayLA();
  const currentYear = Number(today.slice(0, 4));
  const defaultYear = today.slice(5, 7) === "01" ? currentYear - 1 : currentYear;

  const [search, setSearch] = useState("");
  const [person, setPerson] = useState(null);
  const [mode, setMode] = useState("ytd");
  const [year, setYear] = useState(String(defaultYear));
  const [payPeriodId, setPayPeriodId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [includeScheduled, setIncludeScheduled] = useState(false);
  const [decisions, setDecisions] = useState({});

  const payeesQ = useQuery({ queryKey: ["payout-statements-payees"], queryFn: getPayees, staleTime: 5 * 60 * 1000 });
  const llcQ = useQuery({ queryKey: ["payout-statements-llcs"], queryFn: getLlcsWithTemplates, staleTime: 5 * 60 * 1000 });
  const ppQ = useQuery({ queryKey: ["payout-statements-pay-periods"], queryFn: getPayPeriods, staleTime: 5 * 60 * 1000 });

  // Start the pay period picker on the latest period that has been paid,
  // instead of leaving it blank (the list used to open on a far-future period).
  useEffect(() => {
    if (payPeriodId || !ppQ.data) return;
    const id = defaultPayPeriodId(ppQ.data, today);
    if (id) setPayPeriodId(id);
  }, [ppQ.data, payPeriodId, today]);

  const range = useMemo(() => {
    if (mode === "period") return { mode, payPeriodId };
    if (mode === "range") return { mode, from, to };
    return { mode: "ytd", year: Number(year) };
  }, [mode, payPeriodId, from, to, year]);

  // Tax year that bounds the timecard fetch.
  const fetchYear = useMemo(() => {
    if (mode === "period") {
      const pp = (ppQ.data || []).find((p) => p.id === payPeriodId);
      return pp ? Number(pp.pay_date.slice(0, 4)) : Number(year);
    }
    if (mode === "range" && to) return Number(to.slice(0, 4));
    return Number(year);
  }, [mode, payPeriodId, ppQ.data, to, year]);

  const dataQ = useQuery({
    queryKey: ["payout-statements-person", person?.key, fetchYear],
    queryFn: () => getPersonData(person, fetchYear),
    enabled: !!person,
  });

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q.length < 2) return [];
    return (payeesQ.data || [])
      .filter((p) => p.name.toLowerCase().includes(q) || p.aliases.some((a) => String(a).toLowerCase().includes(q)))
      .slice(0, 15);
  }, [search, payeesQ.data]);

  const model = useMemo(() => {
    if (!person || !dataQ.data || !llcQ.data || !ppQ.data) return null;
    return buildPayoutStatements({
      person: { name: person.name, role: person.role },
      payments: dataQ.data.payments,
      llcs: llcQ.data.llcs,
      payPeriods: ppQ.data,
      timecards: dataQ.data.timecards,
      range,
      today,
      includeScheduled,
      duplicateDecisions: decisions,
    });
  }, [person, dataQ.data, llcQ.data, ppQ.data, range, today, includeScheduled, decisions]);

  const pdfPerson = person && { name: person.name, services: servicesDescription(person.role) };
  const ready = model && !model.error && model.unresolvedDuplicates === 0;
  const printable = ready ? model.statements.filter((s) => !s.blocked) : [];

  const makePdf = (st) => renderPayoutStatementPdf({ statement: st, person: pdfPerson, model });
  const openPdf = (st) => window.open(makePdf(st).output("bloburl"), "_blank", "noopener");
  const downloadPdf = (st) => makePdf(st).save(statementFileName(st, pdfPerson, model));
  const downloadZip = () => {
    const files = {};
    for (const st of printable) files[statementFileName(st, pdfPerson, model)] = new Uint8Array(makePdf(st).output("arraybuffer"));
    const zipped = zipSync(files);
    const span = model.mode === "ytd" ? `${model.taxYear}-YTD` : `${model.from}_${model.to}`;
    downloadBlob(new Blob([zipped], { type: "application/zip" }), `${person.name.replace(/[^A-Za-z0-9]+/g, "-")}_payout-statements_${span}.zip`);
  };

  const yearOptions = [];
  for (let y = currentYear; y >= 2024; y -= 1) yearOptions.push(String(y));
  const periodsDesc = pickablePayPeriods(ppQ.data, today);
  const loadError = payeesQ.error || llcQ.error || ppQ.error || dataQ.error;

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-6xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2"><FileText className="w-6 h-6" /> 1099 Payout Statements</h1>
        <p className="text-sm text-muted-foreground">
          One statement per paying company, each in that company&apos;s own template. Informational only — not IRS Form 1099-NEC. Nothing on this screen changes payment records.
        </p>
      </div>

      {loadError && (
        <Card className="border-destructive"><CardContent className="pt-4 text-sm text-destructive">Could not load: {loadError.message}</CardContent></Card>
      )}

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">1. Person</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {person ? (
            <div className="flex items-center gap-3">
              <span className="font-medium">{person.name}</span>
              {person.inactive && <Badge variant="outline">inactive</Badge>}
              <Button size="sm" variant="ghost" onClick={() => { setPerson(null); setDecisions({}); }}>Change</Button>
            </div>
          ) : (
            <>
              <div className="relative max-w-md">
                <Search className="w-4 h-4 absolute left-2 top-2.5 text-muted-foreground" />
                <Input className="pl-8" placeholder="Search by name or alias…" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              {payeesQ.isLoading && <p className="text-xs text-muted-foreground">Loading people…</p>}
              {matches.length > 0 && (
                <div className="border rounded divide-y max-w-md">
                  {matches.map((p) => (
                    <button key={p.key} type="button" className="w-full text-left px-3 py-2 hover:bg-muted text-sm"
                      onClick={() => { setPerson(p); setDecisions({}); setSearch(""); }}>
                      <span className="font-medium">{p.name}</span>
                      {p.aliases.length > 0 && <span className="text-xs text-muted-foreground"> · also {p.aliases.slice(0, 3).join(", ")}</span>}
                      {!p.staffId && <Badge variant="outline" className="ml-2">vendor</Badge>}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">2. Range</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div>
            <label className="text-xs text-muted-foreground block mb-1">Range type</label>
            <Select value={mode} onValueChange={setMode}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ytd">Year to date (tax year)</SelectItem>
                <SelectItem value="period">Single pay period</SelectItem>
                <SelectItem value="range">Custom date range</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {mode === "ytd" && (
            <div>
              <label className="text-xs text-muted-foreground block mb-1">Tax year</label>
              <Select value={year} onValueChange={setYear}>
                <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
                <SelectContent>{yearOptions.map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {mode === "period" && (
            <div>
              <label className="text-xs text-muted-foreground block mb-1">Pay period</label>
              <Select value={payPeriodId} onValueChange={setPayPeriodId}>
                <SelectTrigger className="w-80"><SelectValue placeholder="Pick a pay period" /></SelectTrigger>
                <SelectContent>
                  {periodsDesc.map((p) => (
                    <SelectItem key={p.id} value={p.id}>{fmtDate(p.period_start)} – {fmtDate(p.period_end)} (pay date {fmtDate(p.pay_date)})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {mode === "range" && (
            <>
              <div><label className="text-xs text-muted-foreground block mb-1">From (payment issued)</label><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
              <div><label className="text-xs text-muted-foreground block mb-1">To</label><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
            </>
          )}
          <label className="flex items-center gap-2 text-sm pb-2">
            <Checkbox checked={includeScheduled} onCheckedChange={(v) => setIncludeScheduled(v === true)} />
            Add the next scheduled (unpaid) payout
          </label>
        </CardContent>
      </Card>

      {person && dataQ.isLoading && <p className="text-sm text-muted-foreground">Loading payouts…</p>}
      {model?.error && <p className="text-sm text-destructive">{model.error}</p>}

      {model && !model.error && (
        <>
          <ReviewCard model={model} decisions={decisions} setDecisions={setDecisions} />

          <Card>
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <CardTitle className="text-base">3. Statements ({model.statements.length})</CardTitle>
              <Button size="sm" disabled={!ready || printable.length === 0} onClick={downloadZip}>
                <Archive className="w-4 h-4 mr-1" /> Download all (.zip)
              </Button>
            </CardHeader>
            <CardContent className="space-y-2">
              {!llcQ.data?.templatesLive && (
                <p className="text-sm text-amber-700">Statement templates are not available yet (the database update has not reached production). Every company is blocked until it has a template.</p>
              )}
              {model.unresolvedDuplicates > 0 && (
                <p className="text-sm text-amber-700">Decide every possible double entry above before printing.</p>
              )}
              {model.statements.length === 0 && <p className="text-sm text-muted-foreground">No payouts for this person in this range.</p>}
              {model.statements.map((st) => (
                <div key={st.llcId} className="flex flex-wrap items-center justify-between gap-2 border rounded px-3 py-2">
                  <div>
                    <div className="font-medium">{st.payer.displayName}</div>
                    <div className="text-xs text-muted-foreground">
                      {st.blocked ? <span className="text-destructive">{st.blockReason}</span> : <>{st.template.words.title} · {st.rows.length} payout{st.rows.length === 1 ? "" : "s"}{st.scheduled ? " + 1 scheduled" : ""}</>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold tabular-nums">{fmt(st.total)}</span>
                    <Button size="sm" variant="outline" disabled={!ready || st.blocked} onClick={() => openPdf(st)}><Printer className="w-4 h-4 mr-1" /> Open / print</Button>
                    <Button size="sm" variant="outline" disabled={!ready || st.blocked} onClick={() => downloadPdf(st)}><Download className="w-4 h-4 mr-1" /> Download</Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function ReviewCard({ model, decisions, setDecisions }) {
  const warnings = model.statements.flatMap((s) => s.warnings);
  const flags = model.holidayFlags.filter((f) => Number(f.payDate.slice(0, 4)) >= model.taxYear);
  const nothing = model.duplicates.length === 0 && model.mismatches.length === 0 && flags.length === 0 && warnings.length === 0;
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle className="text-base">Review before printing</CardTitle></CardHeader>
      <CardContent className="space-y-4 text-sm">
        {nothing && <p className="text-muted-foreground">Nothing to review.</p>}

        {model.duplicates.length > 0 && (
          <div className="space-y-2">
            <div className="font-medium flex items-center gap-1"><AlertTriangle className="w-4 h-4 text-amber-600" /> Possible double entries</div>
            {model.duplicates.map((d) => (
              <div key={d.key} className="border rounded p-2 bg-amber-50 space-y-1">
                <div>
                  {fmt(d.amount)} on {fmtDate(d.suspect.pay_date)} (check-register backfill) and {fmtDate(d.other.pay_date)} ({d.other.source.replace(/_/g, " ")}).
                  {" "}Timecards for {d.periodStart ? `${fmtDate(d.periodStart)} – ${fmtDate(d.periodEnd)}` : "that period"} add up to {fmt(d.timecardTotal)} ({d.timecardDays} day{d.timecardDays === 1 ? "" : "s"}), not enough for both.
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant={d.decision === "include" ? "default" : "outline"} onClick={() => setDecisions((m) => ({ ...m, [d.key]: "include" }))}>Include anyway</Button>
                  <Button size="sm" variant={d.decision === "exclude" ? "default" : "outline"} onClick={() => setDecisions((m) => ({ ...m, [d.key]: "exclude" }))}>Exclude this row ({fmtDate(d.suspect.pay_date)})</Button>
                  {!d.decision && <span className="text-xs text-amber-700 self-center">Choose one to print.</span>}
                </div>
              </div>
            ))}
          </div>
        )}

        {model.mismatches.length > 0 && (
          <div>
            <div className="font-medium">Period differences (the pay period is printed)</div>
            <ul className="list-disc ml-5">
              {model.mismatches.map((m) => (
                <li key={m.paymentId}>
                  {m.company}: {fmt(m.amount)} issued {fmtDate(m.issued)} — payment period {m.rowPeriod[0] ? `${fmtDate(m.rowPeriod[0])} – ${fmtDate(m.rowPeriod[1])}` : "none"}
                  {m.payPeriod ? `, pay period ${fmtDate(m.payPeriod[0])} – ${fmtDate(m.payPeriod[1])}` : ""}. {m.reason}
                </li>
              ))}
            </ul>
          </div>
        )}

        {flags.length > 0 && (
          <div>
            <div className="font-medium flex items-center gap-1"><CalendarX className="w-4 h-4" /> Pay dates on a weekend or bank holiday (not changed)</div>
            <ul className="list-disc ml-5">
              {flags.map((f) => (
                <li key={f.payDate}>{fmtDate(f.payDate)} — {f.reason} (period {fmtDate(f.periodStart)} – {fmtDate(f.periodEnd)})</li>
              ))}
            </ul>
          </div>
        )}

        {warnings.length > 0 && (
          <div>
            <div className="font-medium">Company details</div>
            <ul className="list-disc ml-5">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
