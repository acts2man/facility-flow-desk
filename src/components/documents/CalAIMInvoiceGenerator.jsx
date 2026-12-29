// ASC CalAIM invoice generator: fills ASC's "ECM and Community Supports Invoice Claim Form" for one member and one
// billing period. Pick the resident and the home; member, RCFE address and provider details fill in and stay editable.
// Rules and wording: src/lib/calaimInvoice.js. Print / Save as PDF produces the file to email to ASC.

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Receipt, Search, Printer, Plus, Trash2, AlertTriangle } from "lucide-react";
import { GeneratorHeader, PreviewDialog, SectionCard, ImportantNotice, useGeneratorActions } from "./GeneratorShell";
import { todayLA } from "@/lib/dateLA";
import {
  CALAIM_SUBMIT, emptyLine, lineCharge, invoiceTotal, money, usDate, suggestInvoiceNumber, invoiceProblems, calaimText,
} from "@/lib/calaimInvoice";
import { residentSearchText } from "@/lib/residentName";

const FONT = "Arial, Helvetica, sans-serif";
const cell = { border: "1px solid #444", padding: "3px 5px", fontSize: 11, verticalAlign: "top" };

function Row({ label, value, flex = 1 }) {
  return (
    <div style={{ flex, minWidth: 0, padding: "3px 6px", borderBottom: "1px solid #bbb", fontSize: 11 }}>
      <b>{label}</b> {value}
    </div>
  );
}

function Form({ f }) {
  const lines = f.lines.filter((l) => l.start || l.end || l.service || l.count || l.cost);
  const shown = [...lines, ...Array(Math.max(0, 4 - lines.length)).fill(null)];
  return (
    <div className="calaim-page" style={{ width: "100%", maxWidth: "7.5in", margin: "0 auto", background: "#fff", color: "#000", fontFamily: FONT, padding: "0.3in", boxSizing: "border-box" }}>
      <div style={{ fontWeight: 700, fontSize: 18 }}>ECM and Community Supports Invoice Claim Form</div>
      <div style={{ fontSize: 10.5, margin: "4px 0 8px" }}>
        Important: Complete a separate invoice form for each member who received covered services.
        Submit by email to {CALAIM_SUBMIT.email} (preferred) or mail to {CALAIM_SUBMIT.mail.join(", ")}.
      </div>
      <div style={{ fontWeight: 700, fontSize: 12, background: "#e5e7eb", padding: "2px 6px" }}>Section 1a: Billing Provider Information</div>
      <div style={{ display: "flex" }}><Row label="*TIN:" value={f.tin} /><Row label="*Email:" value={f.email} flex={1.5} /></div>
      <div style={{ display: "flex" }}><Row label="*Organization name:" value={f.org} /><Row label="First and last name or DBA:" value={f.dba} /></div>
      <div style={{ display: "flex" }}><Row label="*Address:" value={f.address} flex={2} /><Row label="*City:" value={f.city} /></div>
      <div style={{ display: "flex" }}><Row label="*State:" value={f.state} /><Row label="*ZIP:" value={f.zip} /><Row label="*Phone:" value={f.phone} /></div>

      <div style={{ fontWeight: 700, fontSize: 12, background: "#e5e7eb", padding: "2px 6px", marginTop: 8 }}>Section 2: Member Information</div>
      <div style={{ display: "flex" }}><Row label="*Last name:" value={f.last} /><Row label="*First name:" value={f.first} /><Row label="*DOB:" value={usDate(f.dob)} /></div>
      <div style={{ display: "flex" }}><Row label="*RCFE address:" value={f.rcfeAddress} flex={2} /><Row label="*City:" value={f.rcfeCity} /></div>
      <div style={{ display: "flex" }}><Row label="*State:" value="CA" /><Row label="*Zip:" value={f.rcfeZip} /></div>

      <div style={{ fontWeight: 700, fontSize: 12, background: "#e5e7eb", padding: "2px 6px", marginTop: 8 }}>Section 3: Service & Billing Information</div>
      <Row label="*Managed Medi-Cal Provider:" value={f.mcp} />
      <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 4 }}>
        <thead>
          <tr style={{ background: "#f3f4f6" }}>
            {["#", "*Service start", "*Service end", "*Service name", "*Dx code", "*Modifier(s)", "*Count", "*Cost", "*Charge amount"].map((h) => (
              <th key={h} style={{ ...cell, textAlign: "left" }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((l, i) => (
            <tr key={i}>
              <td style={cell}>{i + 1}</td>
              <td style={cell}>{l ? usDate(l.start) : ""}</td>
              <td style={cell}>{l ? usDate(l.end) : ""}</td>
              <td style={cell}>{l?.service || ""}</td>
              <td style={cell}>{l ? l.diagnosis : "n/a"}</td>
              <td style={cell}>{l ? l.modifiers : "n/a"}</td>
              <td style={cell}>{l?.count || ""}</td>
              <td style={cell}>{l && l.cost !== "" ? money(l.cost) : ""}</td>
              <td style={{ ...cell, textAlign: "right" }}>{l ? money(lineCharge(l)) : "$ 0.00"}</td>
            </tr>
          ))}
          <tr><td colSpan={8} style={{ ...cell, textAlign: "right", fontWeight: 700 }}>Invoice Amount</td><td style={{ ...cell, textAlign: "right", fontWeight: 700 }}>{money(invoiceTotal(f.lines))}</td></tr>
        </tbody>
      </table>

      <div style={{ fontWeight: 700, fontSize: 12, background: "#e5e7eb", padding: "2px 6px", marginTop: 8 }}>Section 4: Administrative Information</div>
      <div style={{ display: "flex" }}><Row label="*Invoice date:" value={usDate(f.invoiceDate)} /><Row label="*Invoice #:" value={f.invoiceNumber} /><Row label="Invoice due date:" value={usDate(f.dueDate)} /></div>
      <Row label="*ASC staff who authorized approval:" value={f.authorizedBy} />
    </div>
  );
}

export default function CalAIMInvoiceGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [f, setF] = useState({
    tin: "", email: "", org: "", dba: "", address: "", city: "", state: "CA", zip: "", phone: "",
    last: "", first: "", dob: "", rcfeAddress: "", rcfeCity: "", rcfeZip: "", mcp: "",
    invoiceDate: todayLA(), invoiceNumber: "", dueDate: "", authorizedBy: "",
    lines: [emptyLine()], ...init,
  });
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const setLine = (i, k, v) => setF((p) => ({ ...p, lines: p.lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)) }));
  const [query, setQuery] = useState("");

  const { data: residents = [] } = useQuery({ queryKey: ["residents", "list-calaim"], queryFn: () => base44.entities.Resident.list("-created_date", 500) });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities", "list-calaim"], queryFn: () => base44.entities.Facility.list("name", 500) });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs", "list-calaim"], queryFn: () => base44.entities.LLC.list("name", 200) });

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return residents
      .filter((r) => residentSearchText(r).includes(q))
      .slice(0, 8);
  }, [residents, query]);

  const pick = (r) => {
    const home = facilities.find((x) => x.id === r.assigned_facility_id);
    const llc = llcs.find((x) => x.id === home?.llc_id || x.llc_id === home?.llc_id);
    setQuery("");
    setF((p) => ({
      ...p,
      first: r.first_name || "", last: r.last_name || "", dob: (r.date_of_birth || "").slice(0, 10),
      rcfeAddress: home?.address || p.rcfeAddress, rcfeCity: home?.city || p.rcfeCity, rcfeZip: home?.zip || p.rcfeZip,
      org: llc?.name || p.org, tin: llc?.ein || p.tin,
      address: home?.address || p.address, city: home?.city || p.city, zip: home?.zip || p.zip,
      phone: home?.phone || p.phone,
      invoiceNumber: p.invoiceNumber || suggestInvoiceNumber(r.first_name, r.last_name, p.lines[0]?.start),
    }));
  };

  const problems = invoiceProblems(f, todayLA());
  const content = () => calaimText(f);
  const name = `CalAIM Invoice ${f.invoiceNumber || ""}`.trim();
  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(content, name, "calaim_invoice", editingDocument, onBack, onSave);

  const inp = (k, label, type = "text") => (
    <div className="space-y-1"><Label className="text-xs">{label}</Label><Input type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} /></div>
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-teal-700 to-teal-900" icon={Receipt} iconBg="bg-teal-500" title="ASC CalAIM Invoice"
        onBack={onBack} onCopy={handleCopy} onDownload={handleDownload} onPrint={handlePrint}
        onSave={() => handleSave(f)} copyMessage={copyMessage} />
      <style>{`
        @page { size: letter portrait; margin: 0.4in; }
        @media print {
          html, body { background: #fff !important; }
          body * { visibility: hidden !important; }
          #calaim-root, #calaim-root * { visibility: visible !important; }
          #calaim-root { position: absolute; left: 0; top: 0; width: 100%; }
          .calaim-no-print { display: none !important; }
        }
      `}</style>
      <div className="max-w-7xl mx-auto p-6 grid lg:grid-cols-5 gap-8">
        <div className="lg:col-span-2 space-y-6 calaim-no-print">
          <SectionCard number="1" icon={Receipt} iconColor="bg-teal-600" title="Resident (fills the form)">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-3 text-gray-400" />
              <Input className="pl-9" placeholder="Find a resident" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            {matches.length > 0 && (
              <div className="border rounded-lg divide-y bg-white">
                {matches.map((m) => (
                  <button key={m.id} type="button" className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50" onClick={() => pick(m)}>
                    {m.first_name} {m.last_name}
                  </button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              {inp("first", "First name")}{inp("last", "Last name")}{inp("dob", "Date of birth", "date")}{inp("mcp", "Managed Medi-Cal Provider")}
              {inp("rcfeAddress", "RCFE address")}{inp("rcfeCity", "RCFE city")}{inp("rcfeZip", "RCFE ZIP")}
            </div>
            <p className="text-xs text-gray-500">The Managed Medi-Cal Provider comes from the CalAIM Authorization Summary.</p>
          </SectionCard>

          <SectionCard number="2" icon={Receipt} iconColor="bg-teal-600" title="Billing provider (the home)">
            <div className="grid grid-cols-2 gap-3">
              {inp("tin", "Tax ID (TIN)")}{inp("email", "Email")}{inp("org", "Organization name")}{inp("dba", "DBA / first and last name")}
              {inp("address", "Address")}{inp("city", "City")}{inp("state", "State")}{inp("zip", "ZIP")}{inp("phone", "Phone")}
            </div>
          </SectionCard>

          <SectionCard number="3" icon={Receipt} iconColor="bg-teal-600" title="Services (one billing period)">
            <p className="text-xs text-gray-500">Dates and service name come from the CalAIM Billing Summary and Authorization Summary. Charge = count x cost. A credit goes on its own line with a negative amount.</p>
            {f.lines.map((l, i) => (
              <div key={i} className="border rounded-lg p-3 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div><Label className="text-xs">Start</Label><Input type="date" value={l.start} onChange={(e) => setLine(i, "start", e.target.value)} /></div>
                  <div><Label className="text-xs">End</Label><Input type="date" value={l.end} onChange={(e) => setLine(i, "end", e.target.value)} /></div>
                </div>
                <div><Label className="text-xs">Service name</Label><Input value={l.service} onChange={(e) => setLine(i, "service", e.target.value)} /></div>
                <div className="grid grid-cols-4 gap-2">
                  <div><Label className="text-xs">Dx</Label><Input value={l.diagnosis} onChange={(e) => setLine(i, "diagnosis", e.target.value)} /></div>
                  <div><Label className="text-xs">Modifier</Label><Input value={l.modifiers} onChange={(e) => setLine(i, "modifiers", e.target.value)} /></div>
                  <div><Label className="text-xs">Count</Label><Input value={l.count} onChange={(e) => setLine(i, "count", e.target.value)} /></div>
                  <div><Label className="text-xs">Cost</Label><Input value={l.cost} onChange={(e) => setLine(i, "cost", e.target.value)} /></div>
                </div>
                <div className="flex justify-between text-sm"><span>Charge: <b>{money(lineCharge(l))}</b></span>
                  {f.lines.length > 1 && <Button variant="ghost" size="sm" onClick={() => setF((p) => ({ ...p, lines: p.lines.filter((_, j) => j !== i) }))}><Trash2 className="w-4 h-4" /></Button>}
                </div>
              </div>
            ))}
            {f.lines.length < 4 && <Button variant="outline" size="sm" onClick={() => setF((p) => ({ ...p, lines: [...p.lines, emptyLine()] }))}><Plus className="w-4 h-4 mr-1" />Add line</Button>}
          </SectionCard>

          <SectionCard number="4" icon={Receipt} iconColor="bg-teal-600" title="Administrative">
            <div className="grid grid-cols-2 gap-3">
              {inp("invoiceDate", "Invoice date", "date")}{inp("invoiceNumber", "Invoice # (unique)")}{inp("dueDate", "Due date (optional)", "date")}{inp("authorizedBy", "ASC staff who authorized")}
            </div>
            <p className="text-xs text-gray-500">Invoice number suggestion: member initials + period start, like JD-02232026.</p>
          </SectionCard>

          {problems.length > 0 ? (
            <ImportantNotice color="amber">
              <AlertTriangle className="w-4 h-4 inline mr-1 -mt-0.5" />Fix before sending, or ASC returns the whole invoice:
              <ul className="list-disc ml-5 mt-1 font-normal">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </ImportantNotice>
          ) : (
            <ImportantNotice color="blue">Nothing missing. Save as PDF, name it with the invoice number, and email it to {CALAIM_SUBMIT.email} (one invoice per PDF, one per email).</ImportantNotice>
          )}
        </div>

        <div className="lg:col-span-3">
          <div className="flex justify-end gap-2 mb-3 calaim-no-print">
            <Button variant="outline" size="sm" onClick={() => setIsPreviewOpen(true)}>Text version</Button>
            <Button size="sm" onClick={handlePrint}><Printer className="w-4 h-4 mr-2" />Print / Save as PDF</Button>
          </div>
          <Card className="border-gray-200 bg-gray-100"><CardContent className="p-4">
            <div id="calaim-root"><Form f={f} /></div>
          </CardContent></Card>
        </div>
      </div>
      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="CalAIM Invoice (text)" content={content()} />
    </div>
  );
}
