// Auto-pay authorization letter — printable 1-page form, two variants.
//
//   variant="card": Authorization Letter - Credit / Debit (3% processing fee)
//   variant="bank": Authorization Letter - Bank Transfer  (1% processing fee)
//
// Residents (or their responsible party) sign this to let the home charge their
// card or bank account for rent automatically. Staff pick the resident; the
// resident's name fills the "I, ____" line and the Name line, and the home fills
// "Authorized Facility" and who is authorized to charge. Everything stays
// editable, and Address, Phone, Date and Signature print blank.
//
// What it NEVER collects or stores: card numbers, bank name, account number or
// routing number. Those print as blank lines for the payer to write by hand (the
// same rule as the CEPS form). Wording and rules live in src/lib/autoPayAuthorization.js.

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CreditCard, Landmark, Search, X, Printer, Lock } from "lucide-react";
import { GeneratorHeader, PreviewDialog, SectionCard, ImportantNotice, useGeneratorActions } from "./GeneratorShell";
import { AUTO_PAY_FORMS, cleanFacilityName, letterBody, autoPayText } from "@/lib/autoPayAuthorization";

const FONT = "Arial, Helvetica, sans-serif";

function Line({ width = "2.5in", value = "" }) {
  return (
    <span
      style={{
        display: "inline-block",
        minWidth: width,
        borderBottom: "1px solid #000",
        paddingLeft: value ? 4 : 0,
        lineHeight: 1.15,
      }}
    >
      {value || " "}
    </span>
  );
}

function Field({ label, value, width = "4.5in" }) {
  return (
    <div style={{ margin: "16px 0", fontSize: 14 }}>
      {label}: <Line width={width} value={value} />
    </div>
  );
}

function Letter({ variant, residentName, authorizedParty, facility }) {
  const f = AUTO_PAY_FORMS[variant];
  const [before, after] = letterBody(variant).split("{authorized}");
  return (
    <div
      className="autopay-page"
      style={{
        width: "100%",
        maxWidth: "7.5in",
        minHeight: "9.5in",
        margin: "0 auto",
        background: "#fff",
        color: "#000",
        fontFamily: FONT,
        fontSize: 14,
        lineHeight: 1.6,
        padding: "0.4in 0.5in",
        boxSizing: "border-box",
      }}
    >
      <div style={{ textAlign: "center", fontWeight: 700, fontSize: 18, textTransform: "uppercase", marginBottom: 28 }}>
        {f.title}
      </div>
      <p style={{ margin: "0 0 10px" }}>To Whom It May Concern,</p>
      <p style={{ margin: "0 0 24px", textAlign: "justify" }}>
        I, <Line width="2.2in" value={residentName} />, {before}
        <Line width="2.2in" value={authorizedParty} />
        {after}
      </p>
      <Field label="Name" value={residentName} />
      <Field label="Address" />
      <Field label="Phone Number" width="3in" />
      <Field label="Authorized Facility" value={facility} width="4in" />
      {f.bankLines && (
        <>
          <Field label="Bank Name" width="4in" />
          <Field label="Account number" width="3.5in" />
          <Field label="Routing number" width="3.5in" />
          <div style={{ margin: "16px 0", fontSize: 14 }}>
            Circle Account type: &nbsp;&nbsp; Checking &nbsp;&nbsp; or &nbsp;&nbsp; Savings
          </div>
        </>
      )}
      <Field label="Date" width="2.5in" />
      <div style={{ marginTop: 36, fontSize: 14 }}>
        Signature: <Line width="4in" />
      </div>
    </div>
  );
}

export default function AutoPayAuthorizationGenerator({ variant = "card", onBack, editingDocument, onSave }) {
  const f = AUTO_PAY_FORMS[variant] || AUTO_PAY_FORMS.card;
  const Icon = variant === "bank" ? Landmark : CreditCard;
  const init = editingDocument?.metadata || {};
  const [residentName, setResidentName] = useState(init.residentName || "");
  const [authorizedParty, setAuthorizedParty] = useState(init.authorizedParty || "");
  const [facility, setFacility] = useState(init.facility || "");
  const [query, setQuery] = useState("");

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "list-recent-autopay"],
    queryFn: () => base44.entities.Resident.list("-created_date", 500),
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", "list-autopay"],
    queryFn: () => base44.entities.Facility.list("name", 500),
  });

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return (residents || [])
      .map((r) => ({
        id: r.id,
        name: [r.first_name, r.last_name].filter(Boolean).join(" ").trim(),
        facilityId: r.assigned_facility_id,
      }))
      .filter((r) => r.name && r.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [residents, query]);

  // Prefill only: the home comes from the resident's current home and stays editable.
  const pickResident = (m) => {
    setResidentName(m.name);
    setQuery("");
    const home = (facilities || []).find((x) => x.id === m.facilityId);
    if (home) {
      const clean = cleanFacilityName(home.name);
      setFacility(clean);
      if (!authorizedParty) setAuthorizedParty(clean);
    }
  };

  const generateContent = () => autoPayText(variant, { residentName, authorizedParty, facility });

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(
      generateContent,
      `${f.menuName}${residentName ? ` - ${residentName}` : ""}`,
      f.docType,
      editingDocument,
      onBack,
      onSave,
    );

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader
        gradient="from-emerald-700 to-emerald-900"
        icon={Icon}
        iconBg="bg-emerald-500"
        title={f.menuName}
        onBack={onBack}
        onCopy={handleCopy}
        onDownload={handleDownload}
        onPrint={handlePrint}
        onSave={() => handleSave({ residentName, authorizedParty, facility })}
        copyMessage={copyMessage}
      />

      <style>{`
        @page { size: letter portrait; margin: 0.5in; }
        @media print {
          html, body { background: #fff !important; }
          body * { visibility: hidden !important; }
          #autopay-form-root, #autopay-form-root * { visibility: visible !important; }
          #autopay-form-root { position: absolute; left: 0; top: 0; width: 100%; margin: 0; padding: 0; }
          .autopay-no-print { display: none !important; }
          .autopay-page { min-height: 0 !important; }
        }
      `}</style>

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1 space-y-6 autopay-no-print">
            <SectionCard number="1" icon={Icon} iconColor="bg-emerald-600" title="Resident">
              {!residentName ? (
                <div className="space-y-2">
                  <Label>Find a resident</Label>
                  <div className="relative">
                    <Search className="w-4 h-4 absolute left-3 top-3 text-gray-400" />
                    <Input className="pl-9" placeholder="Type a name" value={query} onChange={(e) => setQuery(e.target.value)} />
                  </div>
                  {matches.length > 0 && (
                    <div className="border rounded-lg divide-y bg-white">
                      {matches.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50"
                          onClick={() => pickResident(m)}
                        >
                          {m.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
              <div className="space-y-2">
                <Label>Name (prints on "I, ____" and the Name line)</Label>
                <div className="flex gap-2">
                  <Input value={residentName} onChange={(e) => setResidentName(e.target.value)} placeholder="Or type a name" />
                  {residentName && (
                    <Button variant="outline" size="icon" onClick={() => setResidentName("")} aria-label="Clear name">
                      <X className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              </div>
            </SectionCard>

            <SectionCard number="2" icon={Icon} iconColor="bg-emerald-600" title="Who is authorized">
              <div className="space-y-2">
                <Label>Authorize (who may charge)</Label>
                <Input value={authorizedParty} onChange={(e) => setAuthorizedParty(e.target.value)} placeholder="Leave blank to write by hand" />
              </div>
              <div className="space-y-2">
                <Label>Authorized Facility</Label>
                <Input value={facility} onChange={(e) => setFacility(e.target.value)} placeholder="Leave blank to write by hand" />
              </div>
            </SectionCard>

            <ImportantNotice color="amber">
              <Lock className="w-4 h-4 inline mr-1 -mt-0.5" />
              {f.bankLines
                ? "Bank name, account number and routing number are always left blank. The payer writes them in by hand. Nothing here collects or saves them."
                : "Card numbers are never on this form. The payer gives card details to the facility directly. Nothing here collects or saves them."}
              {` Processing fee on this form: ${f.feePercent}.`}
            </ImportantNotice>
          </div>

          <div className="lg:col-span-2">
            <div className="flex items-center justify-between mb-3 autopay-no-print">
              <p className="text-sm text-gray-600">1 page, US Letter. Address, phone, date and signature are filled in by hand.</p>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setIsPreviewOpen(true)}>Text version</Button>
                <Button size="sm" onClick={handlePrint}>
                  <Printer className="w-4 h-4 mr-2" />
                  Print / Save as PDF
                </Button>
              </div>
            </div>
            <Card className="border-gray-200 bg-gray-100">
              <CardContent className="p-6">
                <div id="autopay-form-root" className="mx-auto" style={{ maxWidth: "7.5in" }}>
                  <Letter variant={variant} residentName={residentName} authorizedParty={authorizedParty} facility={facility} />
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title={`${f.title} (text)`} content={generateContent()} />
    </div>
  );
}
