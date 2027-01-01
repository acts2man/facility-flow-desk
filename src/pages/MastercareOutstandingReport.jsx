import React, { useState, useEffect, useMemo, useCallback } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useToast } from "@/components/ui/use-toast";
import {
  Download, Play, ChevronDown, ChevronRight, AlertTriangle, Inbox, Loader2,
  Send, CheckCircle2,
} from "lucide-react";
import { format } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@/components/ui/tooltip";
import PageHeader from "@/components/PageHeader";
import { formatCurrency, safeFormat } from "@/lib/financeUtils";
import {
  buildMasterCareExportModel,
  exportMasterCareCSV,
  exportMasterCareXLSX,
  exportMasterCarePDF,
  masterCarePDFBase64,
  masterCareXLSXBase64,
  masterCarePDFFilename,
  masterCareXLSXFilename,
  paymentBadge,
  paymentSummaryLine,
  remitBadge,
  remitSummaryLine,
  remitConfLabel,
  projectionSummaryLine,
} from "@/lib/mastercareExportModel";

import { usePersonLabel } from "@/hooks/usePersonLabel";
const MASTERCARE_DEFAULT_RECIPIENT = "billing@mastercareplan.com";

// "MMM d, yyyy" from a 'YYYY-MM-DD' string without timezone drift (parse the
// calendar parts directly — new Date('2026-06-29') is UTC midnight and can shift
// a day in Pacific time).
function formatDateOnly(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ""));
  if (!m) return "";
  return format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), "MMM d, yyyy");
}

// Normalize a Postgres timestamptz string for the JS Date parser. Postgres
// serializes timestamps with a space between date and time (e.g.
// "2026-07-24 16:34:22.151-07"); Safari (and other strict parsers) require the
// ISO 'T' separator and a colon in the timezone offset, otherwise new Date()
// returns Invalid Date.
function normalizeTimestampString(value) {
  let s = String(value ?? "").trim();
  if (!s) return s;
  // Space → 'T' between the date and time components.
  s = s.replace(" ", "T");
  // Give a bare numeric offset a colon so strict parsers accept it
  // ("-07" → "-07:00", "-0700" → "-07:00"); already-colonized offsets and a
  // trailing "Z" are left untouched.
  s = s.replace(/([+-]\d{2})(\d{2})?$/, (_, hh, mm) => `${hh}:${mm ?? "00"}`);
  // No timezone designator at all → assume UTC (matches prior behavior for
  // naive timestamps).
  if (!/[zZ]$/.test(s) && !/[+-]\d{2}:\d{2}$/.test(s)) {
    s = `${s}Z`;
  }
  return s;
}

// Safely parse a timestamptz value to a Date, or null if it cannot be parsed.
function parseTimestamp(value) {
  if (value === null || value === undefined || value === "") return null;
  let d = new Date(normalizeTimestampString(value));
  if (isNaN(d.getTime())) {
    // Last resort: try the raw value exactly as given.
    d = new Date(String(value));
  }
  return isNaN(d.getTime()) ? null : d;
}

// Friendly timestamp for the "Sent by … · <when>" banner.
function formatSentAt(value) {
  const d = parseTimestamp(value);
  if (!d) {
    // Fall back to the raw date portion rather than showing "Invalid Date".
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value ?? ""));
    return m ? m[1] : "";
  }
  return d.toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
}

// ── Filter option definitions (label + RPC value) ────────────────────────────
const SOURCE_OPTIONS = [
  { value: "all", label: "All" },
  { value: "legacy", label: "Legacy" },
  { value: "crm", label: "CRM" },
];
const PAYER_OPTIONS = [
  { value: "all", label: "All MasterCare" },
  { value: "recuperative", label: "Recuperative" },
  { value: "long_term", label: "Long-Term" },
];
const VIEW_OPTIONS = [
  { value: "internal", label: "Internal" },
  { value: "mastercare", label: "MasterCare (external)" },
];

const SOURCE_LABELS = Object.fromEntries(SOURCE_OPTIONS.map((o) => [o.value, o.label]));
const PAYER_LABELS = Object.fromEntries(PAYER_OPTIONS.map((o) => [o.value, o.label]));

const num = (v) => (typeof v === "number" ? v : Number(v) || 0);

// Status pill styling — keyed by the human label (shared by internal + masked).
const STATUS_CLASS = {
  "Past Due": "bg-red-100 text-red-800 border-red-200",
  "Due Soon": "bg-amber-100 text-amber-800 border-amber-200",
  "No Due Date": "bg-gray-100 text-gray-600 border-gray-200",
  "Current": "bg-green-100 text-green-800 border-green-200",
};
function StatusPill({ label }) {
  return <Badge variant="outline" className={STATUS_CLASS[label] || ""}>{label}</Badge>;
}

// Explicit per-invoice payment-status sub-row. Rendered under an invoice row
// (both internal + external views) ONLY when payments have been applied, so a
// reader sees the payment status directly instead of inferring it from a smaller
// balance. `inv` accepts the raw RPC row OR the masked model invoice — the shared
// paymentBadge/paymentSummaryLine helpers handle both shapes. In the external/
// print view the itemized payment_detail is rendered inline (not just in the
// tooltip) so MasterCare sees every individual payment and date. colSpan spans
// the full 9-column invoice table.
function PaymentStatusRow({ inv, external, colSpan = 9 }) {
  if (num(inv.payment_count) <= 0) return null;
  const badge = paymentBadge(inv);
  const summary = paymentSummaryLine(inv);
  const detail = inv.payment_detail || "";
  return (
    <TableRow className="border-0 hover:bg-transparent">
      <TableCell colSpan={colSpan} className="py-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {badge && (
            detail ? (
              <TooltipProvider delayDuration={100}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span>
                      <Badge variant="outline" className={`${badge.className} cursor-help`}>{badge.label}</Badge>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs whitespace-pre-wrap break-words">{detail}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            ) : (
              <Badge variant="outline" className={badge.className}>{badge.label}</Badge>
            )
          )}
          {summary && <span className="text-muted-foreground">{summary}</span>}
        </div>
        {external && detail && (
          <p className="mt-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground/70">Payments received:</span> {detail}
          </p>
        )}
      </TableCell>
    </TableRow>
  );
}

// MasterCare remittance sub-row. Rendered UNDER an invoice row (both internal +
// external views) in ADDITION to the status pill and any payment row, and only
// when MasterCare actually reported a remittance for that invoice. Presentation
// only — the invoice stays in its group and in that group's subtotal. `inv`
// accepts the raw RPC row OR the masked model invoice (identical field names).
function RemittanceStatusRow({ inv, colSpan = 9 }) {
  const badge = remitBadge(inv);
  if (!badge) return null;
  const summary = remitSummaryLine(inv);
  const conf = remitConfLabel(inv);
  return (
    <TableRow className="border-0 hover:bg-transparent">
      <TableCell colSpan={colSpan} className="py-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="outline" className={badge.className}>{badge.label}</Badge>
          {summary && <span className="text-muted-foreground">{summary}</span>}
          {conf && <span className="text-muted-foreground/60">{conf}</span>}
        </div>
      </TableCell>
    </TableRow>
  );
}

// "If all reported MasterCare payments land" block — sits directly under the KPI
// strip. Purely derived from the returned rows; the KPI numbers above are the
// real figures and are never adjusted by this.
function RemittanceProjection({ model }) {
  const r = model?.remittance;
  if (!r?.hasAny) return null;
  return (
    <Card className="border-blue-200 bg-blue-50/60">
      <CardContent className="p-4 flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <div>
          <p className="text-xs text-blue-900/70">If all reported MasterCare payments land:</p>
          <p className="text-base font-semibold text-blue-900 mt-0.5">
            {projectionSummaryLine(model)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
          <span className="text-muted-foreground">
            MasterCare Processed (in route){" "}
            <span className="font-semibold text-blue-800">{formatCurrency(r.processedBalance)}</span>
          </span>
          <span className="text-muted-foreground">
            MasterCare Scheduled{" "}
            <span className="font-semibold text-amber-700">{formatCurrency(r.scheduledBalance)}</span>
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

// Segmented control built from plain buttons (matches the app's shadcn button look).
function Segmented({ options, value, onChange, disabled }) {
  return (
    <div className="inline-flex rounded-md border border-input bg-background p-0.5">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          disabled={disabled}
          onClick={() => onChange(opt.value)}
          className={`px-3 py-1.5 text-sm font-medium rounded-sm transition-colors disabled:opacity-50 ${
            value === opt.value
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

// Internal-view row status (label + tint key). Internal view shows raw entity info.
function rowStatus(r) {
  if (r.is_past_due) return { key: "past_due", label: "Past Due" };
  if (r.is_due_soon) return { key: "due_soon", label: "Due Soon" };
  if (r.has_no_due_date) return { key: "no_due_date", label: "No Due Date" };
  return { key: "current", label: "Current" };
}

// All bed-lease homes belong to ONE billing entity (Sacramento Senior Care LLC,
// LLC-0013) even though they sit in differently-named physical homes. Internally
// they collapse into a single group; the physical home is appended to each
// resident line instead of becoming its own Home sub-group.
const BED_LEASE_KEY = "__bed_lease__";
const BED_LEASE_INTERNAL_HEADER = "Sacramento Senior Care — Bed Lease (LLC-0013)";

// Internal grouping: LLC -> Home -> Resident, preserving incoming order. The
// single bed-lease group is the exception — it has residents directly (no Home
// sub-layer) and is flagged isBedLease. The RPC already orders it last.
function groupRows(rows) {
  const llcs = [];
  const llcIndex = new Map();
  const homeIndex = new Map();
  const resIndex = new Map();

  for (const r of rows) {
    const bedLease = !!r.is_bed_lease;
    const bal = num(r.balance);

    const llcKey = bedLease ? BED_LEASE_KEY : (r.llc_id ?? r.llc_name ?? "—");
    let llc = llcIndex.get(llcKey);
    if (!llc) {
      llc = {
        key: llcKey,
        llc_name: bedLease ? BED_LEASE_INTERNAL_HEADER : (r.llc_name || "Unknown LLC"),
        isBedLease: bedLease,
        homes: [],
        residents: [], // populated only for the bed-lease group
        owing: 0,
        pastDue: 0,
      };
      llcIndex.set(llcKey, llc);
      llcs.push(llc);
    }

    // Bed-lease: residents hang directly off the group, separated by physical
    // home, with the home (as-is — "#" prefix kept for internal) appended.
    if (bedLease) {
      const homeName = r.home_name || "Unknown Home";
      const resKey = `${llcKey}|${r.facility_id ?? homeName}|${r.resident_id ?? r.resident_name ?? "—"}`;
      let res = resIndex.get(resKey);
      if (!res) {
        const baseName = r.resident_name || "Unknown Resident";
        res = {
          key: resKey,
          resident_name: `${baseName} — ${homeName}`,
          _sortHome: homeName,
          _sortName: baseName,
          invoices: [],
          owing: 0,
          pastDue: 0,
        };
        resIndex.set(resKey, res);
        llc.residents.push(res);
      }
      res.invoices.push(r);
      res.owing += bal;
      llc.owing += bal;
      if (r.is_past_due) {
        res.pastDue += bal;
        llc.pastDue += bal;
      }
      continue;
    }

    const homeKey = `${llcKey}|${r.facility_id ?? r.home_name ?? "—"}`;
    let home = homeIndex.get(homeKey);
    if (!home) {
      home = { key: homeKey, home_name: r.home_name || "Unknown Home", residents: [], owing: 0, pastDue: 0 };
      homeIndex.set(homeKey, home);
      llc.homes.push(home);
    }

    const resKey = `${homeKey}|${r.resident_id ?? r.resident_name ?? "—"}`;
    let res = resIndex.get(resKey);
    if (!res) {
      res = { key: resKey, resident_name: r.resident_name || "Unknown Resident", invoices: [], owing: 0, pastDue: 0 };
      resIndex.set(resKey, res);
      home.residents.push(res);
    }

    res.invoices.push(r);
    res.owing += bal;
    home.owing += bal;
    llc.owing += bal;
    if (r.is_past_due) {
      res.pastDue += bal;
      home.pastDue += bal;
      llc.pastDue += bal;
    }
  }

  // Sort residents within the bed-lease group by physical home, then name.
  for (const llc of llcs) {
    if (llc.isBedLease) {
      llc.residents.sort(
        (a, b) => a._sortHome.localeCompare(b._sortHome) || a._sortName.localeCompare(b._sortName)
      );
    }
  }

  return llcs;
}

const MONTH_TOTAL_KEYS = ["billed_total", "collected_total", "net_total"];

export default function MastercareOutstandingReport() {
  const who = usePersonLabel();
  const { toast } = useToast();

  const [source, setSource] = useState("all");
  const [payer, setPayer] = useState("all");
  const [dueSoonDays, setDueSoonDays] = useState(7);
  const [viewMode, setViewMode] = useState("internal");

  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState([]);
  const [ytd, setYtd] = useState(null);
  const [monthly, setMonthly] = useState([]);
  const [hasRun, setHasRun] = useState(false);
  const [collapsed, setCollapsed] = useState({}); // group key -> true when collapsed

  // ── Dispatch banner + send-to-MasterCare state ─────────────────────────────
  const [latestDispatch, setLatestDispatch] = useState(null);  // newest row (drives banner)
  const [readyDispatch, setReadyDispatch] = useState(null);    // latest 'ready' row (drives dispatch_id)
  const [sendOpen, setSendOpen] = useState(false);
  const [sendRecipient, setSendRecipient] = useState(MASTERCARE_DEFAULT_RECIPIENT);
  const [sendTestToSelf, setSendTestToSelf] = useState(false);
  const [sending, setSending] = useState(false);

  const reportYear = new Date().getFullYear();

  const runReport = useCallback(async () => {
    setLoading(true);
    const dueSoon = Number.isFinite(Number(dueSoonDays)) ? Number(dueSoonDays) : 7;
    try {
      const [outRes, ytdRes, monthlyRes] = await Promise.all([
        supabase.rpc("get_mastercare_outstanding", {
          p_source: source,
          p_payer: payer,
          p_due_soon_days: dueSoon,
        }),
        supabase.rpc("get_mastercare_ytd", { p_source: source, p_payer: payer }),
        supabase.rpc("get_mastercare_monthly", {
          p_year: reportYear,
          p_source: source,
          p_payer: payer,
        }),
      ]);

      if (outRes.error) throw outRes.error;
      if (ytdRes.error) throw ytdRes.error;
      if (monthlyRes.error) throw monthlyRes.error;

      setRows(Array.isArray(outRes.data) ? outRes.data : []);
      // YTD RPC returns a single row (array of one).
      setYtd(Array.isArray(ytdRes.data) ? ytdRes.data[0] || null : ytdRes.data || null);
      setMonthly(Array.isArray(monthlyRes.data) ? monthlyRes.data : []);
      setHasRun(true);
    } catch (err) {
      toast({
        title: "Report failed to load",
        description: err?.message || "One of the MasterCare report queries returned an error.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [source, payer, dueSoonDays, reportYear, toast]);

  // Auto-run on first load and whenever a toggle / window changes.
  useEffect(() => {
    runReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, payer, dueSoonDays]);

  // ── Client-side totals (so headline always matches the table) ──────────────
  const grouped = useMemo(() => groupRows(rows), [rows]);
  const totalOwing = useMemo(() => rows.reduce((s, r) => s + num(r.balance), 0), [rows]);
  const totalPastDue = useMemo(
    () => rows.reduce((s, r) => s + (r.is_past_due ? num(r.balance) : 0), 0),
    [rows]
  );

  const monthlyTotals = useMemo(() => {
    const t = { billed_total: 0, collected_total: 0, net_total: 0 };
    for (const m of monthly) for (const k of MONTH_TOTAL_KEYS) t[k] += num(m[k]);
    return t;
  }, [monthly]);

  // Masked MasterCare model — drives BOTH the external preview and every export,
  // so masking (no LLC/owner name, no home number, home-grouped) can't be bypassed.
  const exportModel = useMemo(
    () =>
      buildMasterCareExportModel(rows, ytd, monthly, {
        sourceLabel: SOURCE_LABELS[source],
        payerLabel: PAYER_LABELS[payer],
        dueSoonDays: Number(dueSoonDays) || 7,
      }),
    [rows, ytd, monthly, source, payer, dueSoonDays]
  );

  const toggleGroup = (key) => setCollapsed((c) => ({ ...c, [key]: !c[key] }));

  const runExport = (fn, label) => {
    try {
      fn(exportModel);
    } catch (err) {
      toast({
        title: "Export failed",
        description: err?.message || `Could not generate the ${label} file.`,
        variant: "destructive",
      });
    }
  };

  // ── Dispatch banner / accountability ────────────────────────────────────────
  // Latest row drives the banner; latest 'ready' row supplies dispatch_id for the
  // send. Failure here is non-fatal — the report itself still renders.
  const loadDispatch = useCallback(async () => {
    try {
      const [latestRes, readyRes] = await Promise.all([
        supabase
          .from("mastercare_report_dispatch")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(1),
        supabase
          .from("mastercare_report_dispatch")
          .select("*")
          .eq("status", "ready")
          .order("week_of", { ascending: false, nullsFirst: false })
          .order("created_at", { ascending: false })
          .limit(1),
      ]);
      setLatestDispatch(Array.isArray(latestRes.data) ? latestRes.data[0] || null : null);
      setReadyDispatch(Array.isArray(readyRes.data) ? readyRes.data[0] || null : null);
    } catch (err) {
      // Table may not exist yet (pre-migration) — keep the banner hidden quietly.
      console.warn("[MastercareOutstandingReport] dispatch load failed:", err?.message || err);
    }
  }, []);

  useEffect(() => {
    loadDispatch();
  }, [loadDispatch]);

  // ── Send to MasterCare ──────────────────────────────────────────────────────
  // Generates the masked PDF + Excel client-side (same model the download buttons
  // use), base64-encodes both, and hands them to the send-mastercare-report edge
  // function. The edge function owns sandbox/test routing and the dispatch stamp.
  const buildHtmlBody = useCallback(() => {
    const collectedThisWeek = num(latestDispatch?.collected_this_week);
    const collectedRow = latestDispatch?.collected_this_week != null
      ? `<li>Collected this week: <b>${formatCurrency(collectedThisWeek)}</b></li>`
      : "";
    // "If all reported payments land" figures — mirrors the on-screen block and
    // the PDF/Excel summary so the email tells the same story.
    const remit = exportModel.remittance;
    const remitRows = remit?.hasAny
      ? `<li>If all reported payments land — Owing: <b>${formatCurrency(remit.projectedOwing)}</b> · ` +
        `Past Due: <b>${formatCurrency(remit.projectedPastDue)}</b></li>` +
        `<li>MasterCare Processed (in route): <b>${formatCurrency(remit.processedBalance)}</b></li>` +
        `<li>MasterCare Scheduled: <b>${formatCurrency(remit.scheduledBalance)}</b></li>`
      : "";
    return (
      `<p>Hello,</p>` +
      `<p>Attached is the MasterCare Outstanding Report (PDF + Excel).</p>` +
      `<ul>` +
      `<li>Report date: <b>${formatDateOnly(exportModel.reportDate)}</b></li>` +
      `<li>Total Owing: <b>${formatCurrency(totalOwing)}</b></li>` +
      `<li>Total Past Due: <b>${formatCurrency(totalPastDue)}</b></li>` +
      remitRows +
      `<li>YTD Billed: <b>${formatCurrency(exportModel.ytd.billed)}</b></li>` +
      `<li>YTD Collected: <b>${formatCurrency(exportModel.ytd.collected)}</b></li>` +
      `<li>YTD Net: <b>${formatCurrency(exportModel.ytd.net)}</b></li>` +
      collectedRow +
      `</ul>` +
      `<p>Thank you,<br><br>Accounting Department<br>(916) 538-6066 Office</p>`
    );
  }, [exportModel, totalOwing, totalPastDue, latestDispatch]);

  const handleSend = async () => {
    const recipient = (sendRecipient || "").trim();
    if (!sendTestToSelf && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      toast({ title: "Invalid recipient", description: "Please enter a valid email address.", variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      const pdf_base64 = masterCarePDFBase64(exportModel);
      const xlsx_base64 = masterCareXLSXBase64(exportModel);
      const subject = `Sacramento Senior Care — MasterCare Outstanding Report — ${formatDateOnly(exportModel.reportDate)}`;

      const { data, error } = await supabase.functions.invoke("send-mastercare-report", {
        body: {
          recipient_email: recipient,
          subject,
          html_body: buildHtmlBody(),
          pdf_base64,
          pdf_filename: masterCarePDFFilename(exportModel),
          xlsx_base64,
          xlsx_filename: masterCareXLSXFilename(exportModel),
          is_test_send: sendTestToSelf,
          dispatch_id: readyDispatch?.id || null,
        },
      });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || "Send failed");

      if (data.was_sandboxed) {
        toast({
          title: "Sandbox send",
          description: `Redirected to ${data.redirected_to} (intended ${data.intended_recipient || recipient})`,
        });
      } else if (data.was_test) {
        toast({ title: "Test sent to you", description: `Sent to ${data.redirected_to}` });
      } else {
        toast({ title: "Report sent", description: `Sent to ${data.intended_recipient || recipient}` });
      }
      setSendOpen(false);
      setSendTestToSelf(false);
      await loadDispatch();
    } catch (err) {
      toast({
        title: "Send failed",
        description: err?.message || "Could not send the MasterCare report.",
        variant: "destructive",
      });
    } finally {
      setSending(false);
    }
  };

  const showEmpty = hasRun && !loading && rows.length === 0;
  const isExternal = viewMode === "mastercare";

  // Shared invoice-table header (Invoice Date … Status). Used by both views.
  const InvoiceTableHead = (
    <TableHeader>
      <TableRow>
        <TableHead className="w-[110px]">Invoice Date</TableHead>
        <TableHead>Invoice #</TableHead>
        <TableHead>Memo</TableHead>
        <TableHead className="text-right">Total</TableHead>
        <TableHead className="text-right">Paid</TableHead>
        <TableHead className="text-right">Balance</TableHead>
        <TableHead className="w-[110px]">Due Date</TableHead>
        <TableHead className="text-right">Days Past Due</TableHead>
        <TableHead>Status</TableHead>
      </TableRow>
    </TableHeader>
  );

  // Internal resident invoice table (raw entity rows). Shared by the normal
  // Home->Resident path and the bed-lease group's direct-resident path.
  const renderInternalResidentTable = (res) => (
    <div key={res.key} className="px-2 py-2">
      <Table>
        {InvoiceTableHead}
        <TableBody>
          {res.invoices.map((r) => {
            const s = rowStatus(r);
            const rowCls =
              s.key === "past_due" ? "bg-red-50" : s.key === "due_soon" ? "bg-amber-50" : "";
            return (
              <React.Fragment key={r.invoice_id}>
                <TableRow className={rowCls}>
                  <TableCell>{safeFormat(r.invoice_date)}</TableCell>
                  <TableCell className="font-mono text-xs">{r.invoice_number}</TableCell>
                  <TableCell className="max-w-[260px] truncate" title={r.memo || ""}>{r.memo}</TableCell>
                  <TableCell className="text-right">{formatCurrency(num(r.total))}</TableCell>
                  <TableCell className="text-right">{formatCurrency(num(r.amount_paid))}</TableCell>
                  <TableCell className="text-right font-medium">{formatCurrency(num(r.balance))}</TableCell>
                  <TableCell>{r.due_date ? safeFormat(r.due_date) : "—"}</TableCell>
                  <TableCell className="text-right">{r.is_past_due ? r.days_past_due : "—"}</TableCell>
                  <TableCell><StatusPill label={s.label} /></TableCell>
                </TableRow>
                <PaymentStatusRow inv={r} external={false} />
                <RemittanceStatusRow inv={r} />
              </React.Fragment>
            );
          })}
          <TableRow className="bg-muted/20">
            <TableCell colSpan={5} className="font-medium text-right">
              Total owing — {res.resident_name}:
            </TableCell>
            <TableCell className="text-right font-semibold">{formatCurrency(res.owing)}</TableCell>
            <TableCell colSpan={3} />
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="MasterCare Outstanding Report"
        description="Open MasterCare invoices with YTD billed-vs-collected pacing. Downloads always use the masked MasterCare (external) version."
      >
        <div className="flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="gap-2" disabled={loading || rows.length === 0}>
                <Download className="w-4 h-4" /> Download
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => runExport(exportMasterCareCSV, "CSV")}>CSV</DropdownMenuItem>
              <DropdownMenuItem onClick={() => runExport(exportMasterCareXLSX, "Excel")}>Excel (.xlsx)</DropdownMenuItem>
              <DropdownMenuItem onClick={() => runExport(exportMasterCarePDF, "PDF")}>PDF</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            className="gap-2"
            disabled={loading || rows.length === 0}
            onClick={() => { setSendRecipient(MASTERCARE_DEFAULT_RECIPIENT); setSendTestToSelf(false); setSendOpen(true); }}
          >
            <Send className="w-4 h-4" /> Send to MasterCare
          </Button>
        </div>
      </PageHeader>

      {/* Ready-to-send / sent accountability banner */}
      {latestDispatch?.status === "ready" && (
        <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-900">
          <Send className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            <b>This week's MasterCare report is ready to send</b>
            {latestDispatch.week_of ? <> (week of {formatDateOnly(latestDispatch.week_of)})</> : null}.
            {latestDispatch.total_owing != null && (
              <span className="text-blue-800">
                {" "}Snapshot — Owing {formatCurrency(num(latestDispatch.total_owing))}
                {latestDispatch.total_past_due != null && <> · Past Due {formatCurrency(num(latestDispatch.total_past_due))}</>}.
              </span>
            )}
          </span>
        </div>
      )}
      {latestDispatch?.status === "sent" && (
        <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">
          <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            <b>Sent by {latestDispatch.sent_by_name || who(latestDispatch.sent_by_email) || "—"}</b>
            {latestDispatch.sent_at ? <> · {formatSentAt(latestDispatch.sent_at)}</> : null}
            {latestDispatch.recipient_email ? <> · to {latestDispatch.recipient_email}</> : null}
            {latestDispatch.total_owing != null && (
              <span className="text-emerald-800">
                {" "}Snapshot — Owing {formatCurrency(num(latestDispatch.total_owing))}
                {latestDispatch.total_past_due != null && <> · Past Due {formatCurrency(num(latestDispatch.total_past_due))}</>}.
              </span>
            )}
          </span>
        </div>
      )}

      {/* Controls */}
      <Card>
        <CardContent className="p-4 flex flex-wrap items-end gap-6">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">View</Label>
            <Segmented options={VIEW_OPTIONS} value={viewMode} onChange={setViewMode} disabled={loading} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Source</Label>
            <Segmented options={SOURCE_OPTIONS} value={source} onChange={setSource} disabled={loading} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Payer</Label>
            <Segmented options={PAYER_OPTIONS} value={payer} onChange={setPayer} disabled={loading} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground" htmlFor="due-soon">Due-soon window (days)</Label>
            <Input
              id="due-soon"
              type="number"
              min={0}
              value={dueSoonDays}
              onChange={(e) => setDueSoonDays(e.target.value === "" ? "" : Number(e.target.value))}
              onBlur={(e) => { if (e.target.value === "") setDueSoonDays(7); }}
              className="w-28"
              disabled={loading}
            />
          </div>
          <Button onClick={runReport} className="gap-2" disabled={loading}>
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            Run Report
          </Button>
        </CardContent>
      </Card>

      {isExternal && (
        <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            <b>MasterCare (external) preview.</b> LLC/owner names and home numbers are removed and invoices are grouped
            by home and billing entity. This is exactly what every download (CSV, Excel, PDF) will contain.
          </span>
        </div>
      )}

      {/* KPI strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4">
        {[
          { label: "Total Owing", value: formatCurrency(totalOwing), color: "text-gray-900" },
          { label: "Total Past Due", value: formatCurrency(totalPastDue), color: "text-red-600" },
          { label: "YTD Billed", value: formatCurrency(num(ytd?.ytd_billed_total)), color: "text-gray-900" },
          { label: "YTD Collected", value: formatCurrency(num(ytd?.ytd_collected_total)), color: "text-gray-900" },
          { label: "YTD Net", value: formatCurrency(num(ytd?.ytd_net)), color: num(ytd?.ytd_net) < 0 ? "text-amber-600" : "text-gray-900" },
        ].map((kpi) => (
          <Card key={kpi.label}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{kpi.label}</p>
              <p className={`text-2xl font-bold mt-1 ${kpi.color}`}>{kpi.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* "If all reported MasterCare payments land" projection (KPIs above are unchanged) */}
      <RemittanceProjection model={exportModel} />

      {/* Detail */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Outstanding Detail
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {isExternal ? "MasterCare (external) · " : "Internal · "}{SOURCE_LABELS[source]} · {PAYER_LABELS[payer]}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground gap-2">
              <Loader2 className="w-5 h-5 animate-spin" /> Loading report…
            </div>
          ) : showEmpty ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
              <Inbox className="w-10 h-10 mb-3 opacity-40" />
              <p className="font-medium text-foreground">No outstanding invoices</p>
              <p className="text-sm mt-1">No open MasterCare invoices match this filter combination.</p>
            </div>
          ) : isExternal ? (
            /* ── MasterCare (external) — masked, grouped by HOME only ────────── */
            <div className="space-y-4">
              {exportModel.homes.map((home) => {
                const isCollapsed = !!collapsed[home.key];
                return (
                  <div key={home.key} className="border rounded-lg overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleGroup(home.key)}
                      className="w-full flex items-center justify-between px-4 py-2.5 bg-muted/60 hover:bg-muted text-left"
                    >
                      <span className="flex items-center gap-2 font-semibold text-foreground">
                        {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        {home.home_name}
                      </span>
                      <span className="flex items-center gap-4 text-sm">
                        <span className="text-muted-foreground">
                          Owing <span className="font-semibold text-foreground">{formatCurrency(home.owing)}</span>
                        </span>
                        <span className="text-muted-foreground">
                          Past Due <span className="font-semibold text-red-600">{formatCurrency(home.pastDue)}</span>
                        </span>
                      </span>
                    </button>

                    {!isCollapsed && (
                      <div className="divide-y">
                        {home.residents.map((res) => (
                          <div key={res.key} className="px-2 py-2">
                            <p className="px-2 pb-1 text-sm font-medium text-foreground">{res.resident_name}</p>
                            <Table>
                              {InvoiceTableHead}
                              <TableBody>
                                {res.invoices.map((inv, i) => {
                                  const rowCls =
                                    inv.status === "Past Due" ? "bg-red-50"
                                      : inv.status === "Due Soon" ? "bg-amber-50" : "";
                                  return (
                                    <React.Fragment key={`${inv.invoice_number}-${i}`}>
                                      <TableRow className={rowCls}>
                                        <TableCell>{safeFormat(inv.invoice_date)}</TableCell>
                                        <TableCell className="font-mono text-xs">{inv.invoice_number}</TableCell>
                                        <TableCell className="max-w-[260px] truncate" title={inv.memo}>{inv.memo}</TableCell>
                                        <TableCell className="text-right">{formatCurrency(inv.total)}</TableCell>
                                        <TableCell className="text-right">{formatCurrency(inv.paid)}</TableCell>
                                        <TableCell className="text-right font-medium">{formatCurrency(inv.balance)}</TableCell>
                                        <TableCell>{inv.due_date ? safeFormat(inv.due_date) : "—"}</TableCell>
                                        <TableCell className="text-right">{inv.days_past_due === "" ? "—" : inv.days_past_due}</TableCell>
                                        <TableCell><StatusPill label={inv.status} /></TableCell>
                                      </TableRow>
                                      <PaymentStatusRow inv={inv} external />
                                      <RemittanceStatusRow inv={inv} />
                                    </React.Fragment>
                                  );
                                })}
                                <TableRow className="bg-muted/20">
                                  <TableCell colSpan={5} className="font-medium text-right">
                                    Total owing — {res.resident_name}:
                                  </TableCell>
                                  <TableCell className="text-right font-semibold">{formatCurrency(res.owing)}</TableCell>
                                  <TableCell colSpan={3} />
                                </TableRow>
                              </TableBody>
                            </Table>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {exportModel.homes.length > 0 && (
                <div className="flex items-center justify-end gap-8 px-4 py-3 border-t-2 border-foreground/20 bg-muted/40 rounded-b">
                  <span className="text-sm font-bold">
                    Total Owing (all homes): <span className="text-foreground">{formatCurrency(exportModel.totalOwing)}</span>
                  </span>
                  <span className="text-sm font-bold">
                    Total Past Due (all homes): <span className="text-red-600">{formatCurrency(exportModel.totalPastDue)}</span>
                  </span>
                </div>
              )}
            </div>
          ) : (
            /* ── Internal — full view: LLC -> Home -> Resident ──────────────── */
            <div className="space-y-4">
              {grouped.map((llc) => {
                const isCollapsed = !!collapsed[llc.key];
                return (
                  <div key={llc.key} className="border rounded-lg overflow-hidden">
                    {/* LLC header */}
                    <button
                      type="button"
                      onClick={() => toggleGroup(llc.key)}
                      className="w-full flex items-center justify-between px-4 py-2.5 bg-muted/60 hover:bg-muted text-left"
                    >
                      <span className="flex items-center gap-2 font-semibold text-foreground">
                        {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        {llc.llc_name}
                      </span>
                      <span className="flex items-center gap-4 text-sm">
                        <span className="text-muted-foreground">
                          Owing <span className="font-semibold text-foreground">{formatCurrency(llc.owing)}</span>
                        </span>
                        <span className="text-muted-foreground">
                          Past Due <span className="font-semibold text-red-600">{formatCurrency(llc.pastDue)}</span>
                        </span>
                      </span>
                    </button>

                    {!isCollapsed && (
                      <div className="divide-y">
                        {llc.isBedLease
                          ? /* Bed-lease: residents directly under the group, no Home sub-layer. */
                            llc.residents.map((res) => renderInternalResidentTable(res))
                          : llc.homes.map((home) => (
                              <div key={home.key}>
                                {/* Home subheader */}
                                <div className="flex items-center justify-between px-4 py-2 bg-muted/30">
                                  <span className="font-medium text-sm text-foreground">{home.home_name}</span>
                                  <span className="text-sm text-muted-foreground">
                                    Subtotal <span className="font-semibold text-foreground">{formatCurrency(home.owing)}</span>
                                  </span>
                                </div>

                                {home.residents.map((res) => renderInternalResidentTable(res))}
                              </div>
                            ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Grand totals */}
              {grouped.length > 0 && (
                <div className="flex items-center justify-end gap-8 px-4 py-3 border-t-2 border-foreground/20 bg-muted/40 rounded-b">
                  <span className="text-sm font-bold">
                    Total Owing (all LLCs): <span className="text-foreground">{formatCurrency(totalOwing)}</span>
                  </span>
                  <span className="text-sm font-bold">
                    Total Past Due (all LLCs): <span className="text-red-600">{formatCurrency(totalPastDue)}</span>
                  </span>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Monthly billed vs collected */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Monthly Billed vs Collected — {reportYear}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
              <Loader2 className="w-5 h-5 animate-spin" /> Loading…
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Month</TableHead>
                    <TableHead className="text-right">Billed</TableHead>
                    <TableHead className="text-right">Collected</TableHead>
                    <TableHead className="text-right">Net</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {monthly.map((m) => (
                    <TableRow key={m.month_num}>
                      <TableCell>{m.month_label}</TableCell>
                      <TableCell className="text-right">{formatCurrency(num(m.billed_total))}</TableCell>
                      <TableCell className="text-right">{formatCurrency(num(m.collected_total))}</TableCell>
                      <TableCell className={`text-right ${num(m.net_total) < 0 ? "text-amber-600 font-medium" : ""}`}>
                        {formatCurrency(num(m.net_total))}
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="bg-muted/40 font-semibold">
                    <TableCell>Total</TableCell>
                    <TableCell className="text-right">{formatCurrency(monthlyTotals.billed_total)}</TableCell>
                    <TableCell className="text-right">{formatCurrency(monthlyTotals.collected_total)}</TableCell>
                    <TableCell className={`text-right ${monthlyTotals.net_total < 0 ? "text-amber-600" : ""}`}>
                      {formatCurrency(monthlyTotals.net_total)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              <p className="text-xs text-muted-foreground mt-3 flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                Net = billed minus collected for that month. A negative month means more was collected than billed
                (catching up on prior periods). This is a pace metric and does not equal the outstanding balance above.
              </p>
            </>
          )}
        </CardContent>
      </Card>

      {/* Send to MasterCare confirmation dialog */}
      <Dialog open={sendOpen} onOpenChange={(v) => { if (!sending) setSendOpen(v); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Send MasterCare Outstanding Report</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <p>Send this report to <strong>{MASTERCARE_DEFAULT_RECIPIENT}</strong>?</p>
            <div>
              <Label className="text-xs text-muted-foreground" htmlFor="mc-recipient">Recipient</Label>
              <Input
                id="mc-recipient"
                type="email"
                value={sendRecipient}
                onChange={(e) => setSendRecipient(e.target.value)}
                disabled={sendTestToSelf || sending}
                className="mt-1"
              />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="mc-test"
                checked={sendTestToSelf}
                onCheckedChange={(v) => setSendTestToSelf(v === true)}
                disabled={sending}
              />
              <Label htmlFor="mc-test" className="text-sm font-normal cursor-pointer">
                Send a test to myself first
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">
              The masked PDF and Excel (homes only — no LLC/owner detail or home numbers) are attached.
              {sendTestToSelf && " A test goes only to you and does not mark this week's report as sent."}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSendOpen(false)} disabled={sending}>Cancel</Button>
            <Button onClick={handleSend} disabled={sending} className="gap-2">
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              {sending ? "Sending…" : "Send Now"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
