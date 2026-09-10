import React, { useState } from "react";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import {
  AlertCircle, AlertTriangle, Info, CheckCircle2, RefreshCw,
  ChevronDown, ChevronRight, Lock, ArrowUpRight, Search,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/PageHeader";
import FinanceWrapper from "@/components/finance/FinanceWrapper";
import ScopeSelector from "@/components/finance/ScopeSelector";
import { useLLC } from "@/components/finance/LLCContext";
import { CHECK_DEFS, runHealthChecks } from "@/lib/bankRecHealthChecks";

// Per-band presentation. Bands mirror the operator's grouping request:
//   Critical = money is wrong now · Review = probably wrong, a human should look
//   Informational = expected noise / completeness gaps.
const GROUPS = [
  { key: "critical", label: "Critical", caption: "Money is misstated — fix now.", icon: AlertCircle, tone: "text-red-600", ring: "border-red-200" },
  { key: "review", label: "Review", caption: "Likely wrong — a person should confirm.", icon: AlertTriangle, tone: "text-amber-600", ring: "border-amber-200" },
  { key: "informational", label: "Informational", caption: "Expected variance or completeness gaps.", icon: Info, tone: "text-blue-600", ring: "border-blue-200" },
];

const ROWS_SHOWN = 200; // cap the expanded list so a large check can't flood the DOM

// Page through a Supabase-backed entity 1000 rows at a time (PostgREST caps each
// response at 1000). Read-only: this issues SELECTs only, never a write.
async function fetchAll(entity) {
  const PAGE = 1000;
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await entity.list(null, PAGE, offset);
    out.push(...page);
    if (page.length < PAGE) break;
    if (offset > 500000) break; // hard stop; nothing here is that large
  }
  return out;
}

function nowLA() {
  return new Date().toLocaleString("en-US", {
    timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
  });
}

function CheckCard({ def, result }) {
  const [open, setOpen] = useState(false);
  const count = result?.violations?.length ?? 0;
  const scanned = result?.scanned ?? 0;
  const clean = count === 0;
  const scannedNothing = scanned === 0;

  const Icon = clean ? CheckCircle2 : (def.group === "critical" ? AlertCircle : def.group === "review" ? AlertTriangle : Info);
  const iconTone = clean ? "text-emerald-500" : (def.group === "critical" ? "text-red-600" : def.group === "review" ? "text-amber-600" : "text-blue-600");
  const badgeTone = clean
    ? "bg-emerald-100 text-emerald-700"
    : def.group === "critical" ? "bg-red-100 text-red-700"
    : def.group === "review" ? "bg-amber-100 text-amber-700"
    : "bg-blue-100 text-blue-700";

  return (
    <div className={`border rounded-lg ${clean ? "border-border bg-card" : "bg-card"} ${clean ? "" : def.group === "critical" ? "border-red-200" : def.group === "review" ? "border-amber-200" : "border-blue-200"}`}>
      <button
        type="button"
        onClick={() => count > 0 && setOpen((o) => !o)}
        className={`w-full text-left p-4 flex items-start gap-3 ${count > 0 ? "cursor-pointer" : "cursor-default"}`}
      >
        <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconTone}`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold text-foreground">{def.title}</span>
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${badgeTone}`}>
              {clean ? "clear" : `${count} violation${count === 1 ? "" : "s"}`}
            </span>
            {count > 0 && (open ? <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" /> : <ChevronRight className="w-3.5 h-3.5 text-muted-foreground" />)}
          </div>
          <p className="text-sm text-muted-foreground mt-1">{def.blurb}</p>
          <p className="text-[11px] text-muted-foreground/70 mt-1.5">
            Scanned {scanned.toLocaleString()} row{scanned === 1 ? "" : "s"}
            {scannedNothing && <span className="text-amber-600 font-medium"> — nothing in scope to check</span>}
          </p>
        </div>
      </button>

      {open && count > 0 && (
        <div className="border-t px-4 py-3 space-y-2">
          {result.violations.slice(0, ROWS_SHOWN).map((v) => (
            <div key={v.key} className="text-xs border-l-2 border-muted pl-3 py-0.5">
              <p className="font-medium text-foreground break-words">{v.primary}</p>
              {v.secondary && <p className="text-muted-foreground break-words">{v.secondary}</p>}
              {v.meta && <p className="text-muted-foreground/70 font-mono text-[11px] break-words">{v.meta}</p>}
            </div>
          ))}
          {count > ROWS_SHOWN && (
            <p className="text-xs text-muted-foreground italic">…and {count - ROWS_SHOWN} more.</p>
          )}
          {def.link && (
            <Link to={def.link} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline mt-1">
              Investigate in {def.linkLabel} <ArrowUpRight className="w-3 h-3" />
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function HealthCheckInner() {
  const { selectedLLCId, scopeLLCIds, currentLLC } = useLLC();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [run, setRun] = useState(null); // { at, results: Map, scopeLabel }

  const isFacilityScope = selectedLLCId?.startsWith("fac:");
  const allScope = selectedLLCId === "all" || isFacilityScope;
  const scopeLabel = allScope ? "All Entities" : (currentLLC?.name || "Selected LLC");

  async function runChecks() {
    setLoading(true);
    setError(null);
    try {
      const [
        bankTransactions, paymentsRaw, pnisRaw, allocations, invoicesRaw,
        facilities, expenseCategories, residents, paymentMatches,
      ] = await Promise.all([
        fetchAll(base44.entities.BankTransaction),
        fetchAll(base44.entities.AccountingPayment),
        fetchAll(base44.entities.PniTransaction),
        fetchAll(base44.entities.TransactionAllocation),
        fetchAll(base44.entities.AccountingInvoice),
        fetchAll(base44.entities.Facility),
        fetchAll(base44.entities.ExpenseCategory),
        fetchAll(base44.entities.Resident),
        fetchAll(base44.entities.BankPaymentMatch),
      ]);

      // Reduce to the LIVE set for the soft-deletable tables (checks assume this).
      const payments = paymentsRaw.filter((p) => p.is_soft_deleted !== true);
      const invoices = invoicesRaw.filter((i) => i.is_soft_deleted !== true);
      const pnis = pnisRaw.filter((t) => t.deleted_at == null && t.voided_at == null);

      const facilityById = new Map(facilities.map((f) => [f.id, f]));
      const residentById = new Map(residents.map((r) => [r.id, `${r.first_name || ""} ${r.last_name || ""}`.trim() || `resident ${String(r.id).slice(0, 8)}`]));
      const workerAdvCategoryIds = new Set(expenseCategories.filter((c) => c.code === "150").map((c) => c.id));

      const scopeSet = allScope ? null : new Set(scopeLLCIds);
      const results = runHealthChecks(
        { bankTransactions, payments, pnis, allocations, invoices, paymentMatches, facilityById, residentById, workerAdvCategoryIds },
        { scopeSet },
      );
      setRun({ at: nowLA(), results, scopeLabel });
    } catch (e) {
      setError(e?.message || "Failed to run checks.");
    } finally {
      setLoading(false);
    }
  }

  const results = run?.results;
  const totalViolations = results ? [...results.values()].reduce((s, r) => s + r.violations.length, 0) : 0;
  const criticalViolations = results
    ? CHECK_DEFS.filter((d) => d.group === "critical").reduce((s, d) => s + (results.get(d.id)?.violations.length || 0), 0)
    : 0;
  const checksWithIssues = results ? [...results.values()].filter((r) => r.violations.length > 0).length : 0;

  return (
    <div>
      <PageHeader
        title="Bank Rec Health Check"
        description="Read-only integrity checks over deposits, reconciliation, coding and invoices. Reports and links — it never writes, repairs, or deletes anything."
      />

      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <ScopeSelector />
        <Button onClick={runChecks} disabled={loading} className="gap-2">
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          {loading ? "Running checks…" : "Run checks"}
        </Button>
        <span className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
          <Lock className="w-3 h-3" /> Read-only
        </span>
        {run && (
          <p className="text-xs text-muted-foreground">
            Last run {run.at} · scope: {run.scopeLabel}
          </p>
        )}
      </div>

      {error && (
        <Card className="mb-6 border-red-200 bg-red-50">
          <CardContent className="p-4 flex gap-2 items-center text-red-700 text-sm">
            <AlertCircle className="w-4 h-4 shrink-0" />{error}
          </CardContent>
        </Card>
      )}

      {!run && !loading && !error && (
        <Card>
          <CardContent className="py-14 px-6 text-center max-w-2xl mx-auto">
            <Search className="w-10 h-10 text-muted-foreground/30 mx-auto mb-3" />
            <p className="text-sm font-medium text-foreground">Runs 16 invariant checks on demand</p>
            <p className="text-sm text-muted-foreground mt-2">
              Double-linked rows · sum integrity · cross-company links · date plausibility ·
              crossed references · coded-vs-matched contradictions · invoice balance &amp;
              amount-paid integrity · orphaned / stale links.
            </p>
            <p className="text-xs text-muted-foreground/70 mt-3">
              It reads the full bank, payment, PNI, allocation and invoice tables
              (~11k rows) each run, so it does not run automatically. Filter by LLC above,
              then press <span className="font-medium">Run checks</span>.
            </p>
          </CardContent>
        </Card>
      )}

      {loading && !run && (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin mb-3" />
          <p className="text-sm text-muted-foreground">Fetching rows and running checks…</p>
        </div>
      )}

      {results && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
            <Card><CardContent className="p-4 text-center">
              <p className="text-2xl font-bold text-foreground">{totalViolations.toLocaleString()}</p>
              <p className="text-xs text-muted-foreground mt-1">Total violations</p>
            </CardContent></Card>
            <Card><CardContent className="p-4 text-center">
              <p className="text-2xl font-bold text-red-600">{criticalViolations.toLocaleString()}</p>
              <p className="text-xs text-muted-foreground mt-1">Critical violations</p>
            </CardContent></Card>
            <Card><CardContent className="p-4 text-center">
              <p className="text-2xl font-bold text-foreground">{checksWithIssues}<span className="text-base text-muted-foreground">/{CHECK_DEFS.length}</span></p>
              <p className="text-xs text-muted-foreground mt-1">Checks with issues</p>
            </CardContent></Card>
            <Card><CardContent className="p-4 text-center">
              {totalViolations === 0
                ? <CheckCircle2 className="w-7 h-7 text-emerald-500 mx-auto" />
                : <AlertTriangle className="w-7 h-7 text-amber-500 mx-auto" />}
              <p className="text-xs text-muted-foreground mt-1">{totalViolations === 0 ? "All clear" : "Issues found"}</p>
            </CardContent></Card>
          </div>

          {GROUPS.map((g) => {
            const defs = CHECK_DEFS.filter((d) => d.group === g.key);
            const GroupIcon = g.icon;
            return (
              <div key={g.key} className="mb-7">
                <div className="flex items-center gap-2 mb-2">
                  <GroupIcon className={`w-4 h-4 ${g.tone}`} />
                  <h2 className="text-sm font-bold text-foreground uppercase tracking-wide">{g.label}</h2>
                  <span className="text-xs text-muted-foreground">— {g.caption}</span>
                </div>
                <div className="space-y-2.5">
                  {defs.map((def) => (
                    <CheckCard key={def.id} def={def} result={results.get(def.id)} />
                  ))}
                </div>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

export default function HealthCheck() {
  return (
    <FinanceWrapper>
      <HealthCheckInner />
    </FinanceWrapper>
  );
}
