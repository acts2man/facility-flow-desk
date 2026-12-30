import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileText, Download, AlertTriangle, Printer, Lock } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import { todayLA } from "@/lib/dateLA";
import {
  groupByCompany, companyLabel, recipientName, maskTin, statusLabel, form1099FilingThreshold,
  FORM_LABEL, buildIrisRows, irisCsvFiles, irisFileName, IRIS_TEMPLATE_VERIFIED, IRIS_MAX_RECORDS_PER_FILE,
  formatEin, copyBBlocker, irisExportBlocker,
} from "@/lib/form1099Filing";
import { renderCopyBPdf, renderCompanyCopyBPdf, copyBFileName } from "@/lib/form1099CopyBPdf";
import { fetchForm1099FilingRows, fetchIrisExportTins, PIN_ERROR_TEXT } from "@/lib/form1099FilingApi";
import TaxInfoRequestsPanel from "@/components/payroll/TaxInfoRequestsPanel";

// ── 1099 Filing ──────────────────────────────────────────────────────────────
// Review each paying company's 1099s for a tax year, print recipient copies
// (Copy B) and build the IRIS data file. The filing part writes nothing; the
// "Missing tax info" panel makes one-time W-9 links (TaxInfoRequestsPanel).
// Amounts come from form_1099_filing_rows(), which splits the shared 1099 sum
// (form_1099_report_rows) by paying company and applies the reporting floor
// per company. Full TINs only through form_1099_iris_export(), behind the
// 6-digit PIN, one company at a time, logged per number in the database.
//
// Screen gate: PAYROLL_PATHS keeps the route out of reach and
// PayrollAccessGuard blocks the render (the payroll seats). In Postgres the
// filing rows re-check has_finance_access() (the 1099 Report's gate); the
// full-TIN export re-checks has_finance_access() AND _can_access_ssn() AND
// can_run_payout(), so the export is no wider than this page.
export default function Form1099Filing() {
  return (
    <PayrollAccessGuard>
      <Form1099FilingContent />
    </PayrollAccessGuard>
  );
}

const fmt = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Revoking the object URL right after click() can cancel the download in some
// browsers, and several clicks in one tick can be blocked as a pop-up burst.
// A lost TIN file costs a second PIN entry and a second set of log rows, so
// revoke later and space the files out.
function downloadText(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function downloadAll(files) {
  for (let i = 0; i < files.length; i += 1) {
    if (i > 0) await sleep(700);
    downloadText(files[i].text, files[i].name);
  }
}

function YesNo({ ok, yes = "Yes", no = "No" }) {
  return ok
    ? <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">{yes}</Badge>
    : <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-200">{no}</Badge>;
}

function Form1099FilingContent() {
  const currentYear = Number(todayLA().slice(0, 4));
  const [year, setYear] = useState("2026");
  const yearOptions = useMemo(() => {
    const ys = [];
    for (let y = Math.max(currentYear, 2026); y >= 2024; y -= 1) ys.push(String(y));
    return ys;
  }, [currentYear]);

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["form-1099-filing", year],
    queryFn: () => fetchForm1099FilingRows(year),
    staleTime: 60000,
  });
  const companies = useMemo(() => groupByCompany(rows), [rows]);
  const [tab, setTab] = useState("");
  const activeTab = companies.some((c) => c.llc_id === tab) ? tab : companies[0]?.llc_id || "";
  // From 2027 on no floor is set yet (inflation-adjusted): the page blocks the
  // year instead of silently using $2,000, and so does the export in SQL.
  const knownFloor = form1099FilingThreshold(year);
  const threshold = knownFloor == null ? null
    : (rows[0]?.threshold != null ? Number(rows[0].threshold) : knownFloor);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          <FileText className="w-6 h-6 text-indigo-600" /> 1099 Filing — {year}
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          Each paying company files its own 1099s. A recipient gets a form from a company when that company paid them
          {" "}{threshold == null ? "the year's floor" : fmt(threshold)} or more in {year}. Amounts are computed live from the 1099 ledger; nothing is stored.
        </p>
      </div>

      <Card>
        <CardContent className="p-4 flex flex-wrap items-end gap-4">
          <div className="w-40">
            <label className="text-xs font-medium text-gray-500 mb-1 block">Tax year</label>
            <Select value={year} onValueChange={setYear}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{yearOptions.map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <p className="text-xs text-gray-500 max-w-xl">
            Reporting floor: $600 for payments made through 2025, $2,000 for payments made in 2026 (IRS, Instructions
            for Forms 1099-MISC and 1099-NEC). The floor from 2027 on is adjusted for inflation and is not set here yet.
          </p>
        </CardContent>
      </Card>

      {error && (
        <Card className="border-rose-200 bg-rose-50">
          <CardContent className="p-4 text-sm text-rose-700 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" /> Could not load the filing list: {error.message}
          </CardContent>
        </Card>
      )}

      {threshold == null ? (
        <Card className="border-rose-200 bg-rose-50">
          <CardContent className="p-4 text-sm text-rose-700 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" /> No 1099 reporting floor is set for {year} yet. The IRS adjusts it for
            inflation from 2027 on; the CRM must be updated with the published amount before {year} forms can be prepared.
          </CardContent>
        </Card>
      ) : isLoading ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : companies.length === 0 && !error ? (
        <p className="text-sm text-gray-400">No 1099 payments recorded for {year}.</p>
      ) : (
        <Tabs value={activeTab} onValueChange={setTab}>
          <TabsList className="flex flex-wrap h-auto">
            {companies.map((c) => (
              <TabsTrigger key={c.llc_id} value={c.llc_id} className="text-xs">
                {companyLabel(c)} ({c.readyCount}/{c.recipients.length})
              </TabsTrigger>
            ))}
          </TabsList>
          {companies.map((c) => (
            <TabsContent key={c.llc_id} value={c.llc_id}>
              <CompanyPanel company={c} year={year} />
            </TabsContent>
          ))}
        </Tabs>
      )}

      <TaxInfoRequestsPanel year={year} />
    </div>
  );
}

function CompanyPanel({ company, year }) {
  const [exportOpen, setExportOpen] = useState(false);
  const ready = company.recipients.filter((r) => r.readiness.ready);
  const companyCopyBBlock = copyBBlocker(company)
    || (ready.length === 0 ? "No recipient is ready yet" : null);
  const irisBlock = irisExportBlocker(company);

  // Only ready recipients: a copy for one who is not would print "not on file".
  const printAll = () => {
    if (companyCopyBBlock) return;
    renderCompanyCopyBPdf({ company, recipients: ready, year })
      .save(copyBFileName({ company, recipient: null, year }));
  };

  return (
    <div className="space-y-4 mt-4">
      <Card className={company.payer.ready ? "" : "border-amber-300"}>
        <CardHeader className="pb-2"><CardTitle className="text-base">Paying company</CardTitle></CardHeader>
        <CardContent className="text-sm space-y-1">
          <div><span className="text-gray-500">Legal name:</span> {company.payer_name || <span className="text-rose-700">missing</span>}</div>
          <div><span className="text-gray-500">EIN:</span> {formatEin(company.payer_ein) || <span className="text-rose-700">missing</span>}</div>
          <div><span className="text-gray-500">Address:</span> {company.payer_address || <span className="text-rose-700">missing</span>}</div>
          {company.payer.missing.length > 0 && (
            <div className="text-rose-700 flex items-center gap-1 pt-1">
              <AlertTriangle className="w-4 h-4" /> Company missing: {company.payer.missing.join(" / ")}. Fix it in the LLC Directory before filing.
            </div>
          )}
          {company.payer.warnings.length > 0 && (
            <div className="text-amber-700 text-xs">Also missing: {company.payer.warnings.join(", ")}.</div>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-2">
        <span title={companyCopyBBlock || ""}>
          <Button variant="outline" className="gap-2" onClick={printAll} disabled={!!companyCopyBBlock}>
            <Printer className="w-4 h-4" /> Print all ready for this company
          </Button>
        </span>
        <span title={irisBlock || ""}>
          <Button className="gap-2" onClick={() => setExportOpen(true)} disabled={!!irisBlock}>
            <Download className="w-4 h-4" /> IRIS data file
          </Button>
        </span>
        <span className="text-xs text-gray-500 self-center">
          {company.recipients.length} recipient{company.recipients.length === 1 ? "" : "s"} at or above the floor · {ready.length} ready ·
          {" "}{fmt(company.total)} · {company.belowFloor} below the floor (no form)
        </span>
      </div>
      {(companyCopyBBlock || irisBlock) && (
        <p className="text-xs text-amber-800">
          {irisBlock ? `IRIS data file unavailable: ${irisBlock}. ` : ""}
          {companyCopyBBlock ? `Copy B printing unavailable: ${companyCopyBBlock}.` : ""}
        </p>
      )}
      {!companyCopyBBlock && ready.length < company.recipients.length && (
        <p className="text-xs text-amber-800">
          Print all includes only the {ready.length} ready recipient{ready.length === 1 ? "" : "s"}; a recipient who is not
          ready cannot be printed until the missing items are fixed.
        </p>
      )}

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Recipient</TableHead>
                <TableHead>Form</TableHead>
                <TableHead className="text-right">Amount {year}</TableHead>
                <TableHead>TIN on file</TableHead>
                <TableHead>W-9</TableHead>
                <TableHead>Address</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {company.recipients.length === 0 ? (
                <TableRow><TableCell colSpan={8} className="text-center py-8 text-gray-400">Nobody reached the floor for this company in {year}.</TableCell></TableRow>
              ) : company.recipients.map((r) => (
                <TableRow key={`${r.form_type}-${r.vendor_id || r.recipient_name}`}>
                  <TableCell className="text-sm font-medium">{recipientName(r)}</TableCell>
                  <TableCell className="text-xs">{FORM_LABEL[r.form_type]}{r.form_type === "misc_rent" ? " (rent)" : ""}</TableCell>
                  <TableCell className="text-right text-sm font-semibold">{fmt(r.amount)}</TableCell>
                  <TableCell className="text-xs font-mono">
                    {r.has_tin ? maskTin(r.tax_id_last4, r.tax_id_type) || "Yes" : <YesNo ok={false} no={r.tin_unreadable ? "Re-enter" : "No"} />}
                  </TableCell>
                  <TableCell><YesNo ok={r.has_w9} /></TableCell>
                  <TableCell><YesNo ok={!r.readiness.missing.includes("address")} yes="Complete" no="Incomplete" /></TableCell>
                  <TableCell>
                    {r.readiness.ready
                      ? <Badge className="bg-emerald-600 hover:bg-emerald-600">Ready</Badge>
                      : <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-200">{statusLabel(r.readiness)}</Badge>}
                  </TableCell>
                  <TableCell>
                    {(() => {
                      const block = copyBBlocker(company, r);
                      return (
                        <span title={block ? `Cannot print: ${block}` : ""}>
                          <Button size="sm" variant="ghost" className="gap-1 text-xs" disabled={!!block}
                            onClick={() => renderCopyBPdf({ company, recipient: r, year }).save(copyBFileName({ company, recipient: r, year }))}>
                            <FileText className="w-3 h-3" /> Copy B
                          </Button>
                        </span>
                      );
                    })()}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <IrisExportDialog open={exportOpen} onOpenChange={setExportOpen} company={company} year={year} />
    </div>
  );
}

function IrisExportDialog({ open, onOpenChange, company, year }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [excluded, setExcluded] = useState([]);

  const build = async (tins) => {
    const out = [];
    let left = [];
    for (const formType of ["nec", "misc_rent"]) {
      const { rows, excluded: ex } = buildIrisRows({ company, year, formType, tins });
      left = left.concat(ex.map((e) => ({ ...e, form: FORM_LABEL[formType] })));
      const files = irisCsvFiles(rows);
      files.forEach((text, i) => out.push({
        text, name: irisFileName({ company, year, formType, part: i + 1, parts: files.length, withTins: !!tins }),
      }));
    }
    setExcluded(left);
    await downloadAll(out);
    return out.length;
  };

  const exportWithTins = async () => {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetchIrisExportTins({ pin, year, llcId: company.llc_id });
      if (res.error) {
        setMessage(PIN_ERROR_TEXT[res.error] || "The export was refused.");
        return;
      }
      const n = await build(res.rows || []);
      setMessage(`${n} file${n === 1 ? "" : "s"} downloaded. Every full tax ID in them was logged.`);
    } catch (e) {
      setMessage(`Export failed: ${e.message}`);
    } finally {
      setPin("");
      setBusy(false);
    }
  };

  const exportWithoutTins = async () => {
    setBusy(true);
    try {
      const n = await build(null);
      setMessage(`${n} file${n === 1 ? "" : "s"} downloaded WITHOUT tax IDs. These cannot be uploaded to IRIS.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) { setMessage(""); setExcluded([]); setPin(""); } }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>IRIS data file — {companyLabel(company)}</DialogTitle>
          <DialogDescription>
            One file per form type, at most {IRIS_MAX_RECORDS_PER_FILE} recipients each. Recipients missing a TIN or an
            address are left out and listed below.
          </DialogDescription>
        </DialogHeader>
        {!IRIS_TEMPLATE_VERIFIED && (
          <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
            The column order has not been checked against the official IRIS template (it can only be downloaded inside the
            IRIS Taxpayer Portal). Download the template there and copy these columns into it before uploading.
          </div>
        )}
        {!company.payer.ready && (
          <div className="text-xs text-rose-700">Company missing: {company.payer.missing.join(" / ")}.</div>
        )}
        <div className="space-y-2">
          <label className="text-xs font-medium text-gray-600 flex items-center gap-1"><Lock className="w-3 h-3" /> Your 6-digit PIN</label>
          <Input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
        </div>
        {message && <p className="text-sm text-gray-700">{message}</p>}
        {excluded.length > 0 && (
          <div className="text-xs max-h-40 overflow-y-auto border rounded p-2">
            <p className="font-medium mb-1">Left out of the file ({excluded.length}):</p>
            {excluded.map((e, i) => <div key={i}>{e.form} · {e.name} — {e.reason}</div>)}
          </div>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={exportWithoutTins} disabled={busy}>Without TINs (not uploadable)</Button>
          <Button onClick={exportWithTins} disabled={busy || pin.length !== 6}>{busy ? "Checking…" : "Export with TINs"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
