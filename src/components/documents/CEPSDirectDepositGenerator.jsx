// CEPS Direct Deposit and Paycard Information Form — printable 2-page form.
//
// CEPS (the payee service) hands this form to clients who want their payments
// by direct deposit to a bank account or to a Rapid! paycard. Page 1 explains
// the service and the paycard fees; page 2 is the authorization the client
// fills in and signs, then mails or faxes to CEPS with a voided check.
//
// What this generator fills: the client's name (picked from Residents, or typed)
// and the account-type boxes at the top of page 2. That is all.
//
// What it NEVER fills or stores: routing number, account number, birthdate and
// SSN. Those print as blank lines for the client to handwrite, the same way
// the sensitive-document rules treat ACH and card forms. Nothing in this file
// reads or writes them, and the saved document holds names and tick-boxes only.
//
// The form text is CEPS's own wording (revised 11/18/22), reproduced as-is.

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Banknote, Search, X, Printer, Lock } from "lucide-react";
import { GeneratorHeader, PreviewDialog, SectionCard, ImportantNotice, useGeneratorActions } from "./GeneratorShell";

const FORM_REVISED = "11/18/22";
const LOGO_SRC = "/ceps-logo.jpg";

const ACCOUNT_TYPES = [
  { key: "client_paycard", label: "Client Paycard" },
  { key: "client_acct", label: "Client Acct" },
  { key: "landlord_vendor_acct", label: "Landlord/Vendor Acct" },
  { key: "multiple_locations", label: "Multiple CEPS Locations" },
];

const FEES = [
  ["One Time Cost of Card", "Waived", false],
  ["Allpoint & MoneyPass ATM Withdrawal", "$0.00", true],
  ["Other ATM Withdrawal", "$2.50", true],
  ["POS Transaction Denials", "$0.50", true],
  ["Other ATMs Balance Inquiries", "$0.99", true],
  ["ATM denials", "$0.75", true],
  ["Allpoint & Money Pass Balance Inquiries", "$0.00", true],
  ["Monthly Fee Deducted from your CEPS account", "$0.00", false],
  ["POS Mastercard transaction (swipe card as credit)", "$0.00", false],
  ["Balance Inquiry via IVR (Interactive Voice Response-Telephone)", "$0.00", false],
  ["POS – Pin purchase (using your card at a store with your pin #)", "$0.00", false],
  ["Card Replacement - First is FREE/Then $5 (Lost Card 10 days)", "$5.00", false],
  ["Inactivity Fee", "$4.95", false],
];

const BULLETS = [
  "Pending Rapid! approval, it takes 7 to 10 days after you enroll or activate your card to receive your first deposit. Your current direct deposit or pay card will be cancelled and you will receive paper checks while your application is processed.",
  "Direct Deposit is not available on weekends or bank holidays. If you are expecting a direct deposit on a Monday that is a bank holiday, you will receive it on the following Tuesday after the holiday.",
  "SSA still requires that you provide receipts when you are on direct deposit. You can hand deliver, fax, or mail in your receipts.",
  "If we do not receive your funds from Social Security in a timely manner your direct deposit may be delayed or stopped. Therefore, we do not recommend signing up for autopay or bill pay.",
  "If you have a mobile phone you can download the Rapid! App and sign up for text alerts for FREE.",
  "You agree to inform CEPS immediately if your phone number or address changes. If we are unable to reach you, we will stop sending payments.",
];

const AGREEMENT = [
  "I hereby authorize CEPS to initiate automatic deposits to my account or to my Rapid! paycard at the financial institution named below. I understand that if Social Security does not send funds in a timely manner or we do not have contact with you, the direct deposit may be delayed or stopped. Due to this possibility, setting up autopay or bill payment from your account is not recommended and is at your own risk.",
  "In the event funds are deposited erroneously into my account, I authorize CEPS to debit my account(s). I understand that CEPS reserves the right to refuse any direct deposit request. I also understand that all direct deposits are made through the Automated Clearing House (ACH), and that funds availability is subject to the terms and limitations of the ACH as well as my financial institution.",
  "Further, I agree not to hold CEPS responsible for any delay, loss of funds, or fees due to incorrect or incomplete information supplied by me or by the financial institution or due to an error on the part of the financial institution or CEPS in depositing funds to my account. Terms and Conditions are subject to change.",
  "By signing below, I acknowledge that this agreement will remain in effect until CEPS receives a written notice of cancellation from me or my financial institution, until I submit a new direct deposit form to CEPS, or discontinue my services with CEPS.",
];

const SIGNATURE_TEXT =
  "By signing below I acknowledge that I have read and understand all of the above. I also understand that my account and agreement is with the financial institution I have selected above. This indemnification and hold harmless agreement shall include indemnity against all costs (including without limitation, reasonable attorney's fees and court costs), expenses and liabilities incurred in or in connection with any such claim or proceeding brought thereon and in defense thereof. CEPS is not responsible for any fees incurred and the use and care of your account, card, and pin is your responsibility. I agree to NOT share my PIN. Paycards are pending a 7-10 day Rapid! approval.";

const FONT = "Arial, Helvetica, sans-serif";

function splitName(full) {
  const parts = String(full || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: "" };
  return { first: parts[0], last: parts[parts.length - 1] };
}

// A blank line to handwrite on. width in px/em; `value` prints on the line.
function Line({ width = "2in", value = "" }) {
  return (
    <span
      style={{
        display: "inline-block",
        minWidth: width,
        borderBottom: "1px solid #000",
        textAlign: "left",
        paddingLeft: value ? 4 : 0,
        lineHeight: 1.1,
      }}
    >
      {value || " "}
    </span>
  );
}

function Box({ checked }) {
  return (
    <span
      style={{
        display: "inline-block",
        width: 13,
        height: 13,
        border: "1.5px solid #000",
        borderRadius: 3,
        verticalAlign: "middle",
        textAlign: "center",
        lineHeight: "11px",
        fontSize: 12,
        fontWeight: 700,
      }}
    >
      {checked ? "✓" : ""}
    </span>
  );
}

function Banner({ children }) {
  return (
    <div
      style={{
        background: "#000",
        color: "#fff",
        textAlign: "center",
        fontWeight: 700,
        fontSize: 12.5,
        fontFamily: "Georgia, 'Times New Roman', serif",
        padding: "2px 0",
        margin: "10px 0 8px",
      }}
    >
      {children}
    </div>
  );
}

function PageFooter({ n }) {
  return (
    <div style={{ position: "absolute", left: 0, bottom: 0, fontSize: 10.5, color: "#111" }}>
      <b>{n}</b> | Page &nbsp;Revised {FORM_REVISED}
    </div>
  );
}

function Page({ children }) {
  return (
    <div
      className="ceps-page"
      style={{
        position: "relative",
        width: "100%",
        maxWidth: "7.5in",
        minHeight: "10in",
        margin: "0 auto",
        background: "#fff",
        color: "#000",
        fontFamily: FONT,
        fontSize: 12,
        lineHeight: 1.35,
        padding: "0 0 0.3in",
        boxSizing: "border-box",
      }}
    >
      {children}
    </div>
  );
}

function PageOne() {
  return (
    <Page>
      <img src={LOGO_SRC} alt="CEPS Community Engaged Payee Support" style={{ width: 62, height: 62 }} />
      <div style={{ textAlign: "center", textDecoration: "underline", fontSize: 13, marginTop: -28, marginBottom: 12 }}>
        Direct Deposit and Paycard Information
      </div>
      <p style={{ fontSize: 13.5, margin: "0 0 10px" }}>
        <b>CEPS</b> is pleased to be able to provide the option of using direct deposit for our clients who have
        bank accounts or the Rapid! paycard.
      </p>
      <p style={{ fontSize: 13.5, margin: "0 0 6px" }}>
        Here are some things you should know about Direct Deposit to your bank account or to your Rapid! paycard:
      </p>
      <ul style={{ fontSize: 13.5, margin: "0 0 10px", paddingLeft: 26 }}>
        {BULLETS.map((b) => (
          <li key={b} style={{ marginBottom: 3 }}>{b}</li>
        ))}
      </ul>
      <div style={{ border: "1.5px solid #000", borderRadius: 3, padding: "6px 10px", fontSize: 11.5, margin: "0 0 12px" }}>
        {FEES.map(([label, price, bold]) => (
          <div key={label} style={{ display: "flex", alignItems: "baseline", fontWeight: bold ? 700 : 400, lineHeight: 1.45 }}>
            <span>{label}</span>
            <span style={{ flex: 1, borderBottom: "1px dotted #000", margin: "0 4px", transform: "translateY(-3px)" }} />
            <span>{price}</span>
          </div>
        ))}
      </div>
      <p style={{ fontSize: 13.5, margin: "0 0 12px" }}>
        If you would like to take advantage of this valuable service, please fill out the reverse side and mail or fax
        it (with a voided check for direct deposit) to:
      </p>
      <div style={{ textAlign: "center", fontWeight: 700, fontSize: 11.5, borderBottom: "1px solid #000", paddingBottom: 2 }}>
        Locations
      </div>
      <div style={{ display: "flex", justifyContent: "space-around", textAlign: "center", fontSize: 11.5, marginTop: 6 }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 12.5 }}>CEPS Sacramento</div>
          <div>ATTN: Direct Deposit</div>
          <div>3111 Fulton Ave Ste 101</div>
          <div>Sacramento, CA 95821</div>
          <div>916-348-1894</div>
        </div>
        <div>
          <div style={{ fontWeight: 700, fontSize: 12.5 }}>CEPS Modesto</div>
          <div>ATTN: Direct Deposit</div>
          <div>529 14<sup>th</sup> St</div>
          <div>Modesto, CA 95354</div>
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#1d4ed8", margin: "18px 0 28px" }}>
        <span style={{ textDecoration: "underline" }}>Info@CEPSonline.org</span>
        <span style={{ textDecoration: "underline" }}>www.CEPSonline.org</span>
      </div>
      <PageFooter n={1} />
    </Page>
  );
}

function PageTwo({ clientName, first, last, types }) {
  const row = { margin: "9px 0", fontSize: 13 };
  return (
    <Page>
      <img src={LOGO_SRC} alt="CEPS" style={{ width: 52, height: 52 }} />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontWeight: 700, fontSize: 13, marginTop: 4 }}>
        {ACCOUNT_TYPES.map((t) => (
          <span key={t.key}>
            <Box checked={!!types[t.key]} /> {t.label}
          </span>
        ))}
      </div>

      <Banner>Direct Deposit Authorization Agreement</Banner>
      <div style={{ fontSize: 9.5, lineHeight: 1.3 }}>
        {AGREEMENT.map((p) => (
          <p key={p.slice(0, 20)} style={{ margin: "0 0 5px" }}>{p}</p>
        ))}
      </div>

      <Banner>Direct Deposit Account Information</Banner>
      <div style={row}>Client Name: <Line width="2.3in" value={clientName} /> &nbsp;&nbsp; Account Holder: <Line width="2.2in" /></div>
      <div style={row}>Account Holder Email: <Line width="5.3in" /></div>
      <div style={row}>
        Name of Financial Institution: <Line width="2.5in" /> &nbsp;&nbsp; Checking <Box /> &nbsp; Savings <Box />
      </div>
      <div style={row}>Routing Number: <Line width="2.2in" /> &nbsp;&nbsp; Account Number: <Line width="2.2in" /></div>
      <div style={{ textAlign: "center", fontWeight: 700, fontSize: 10.5 }}>
        Please attach a voided check or bank statement and return with this form.
      </div>

      <Banner>Rapid! Paycard Account Information</Banner>
      <div style={row}>First Name: <Line width="1.7in" value={first} /> &nbsp; MI: <Line width="0.5in" /> &nbsp; Last Name: <Line width="2.3in" value={last} /></div>
      <div style={row}>
        Phone Number: <Line width="2.3in" /> &nbsp; Type: Cell <Line width="0.35in" /> Home <Line width="0.35in" /> Msg <Line width="0.35in" />
      </div>
      <div style={row}>Physical Address: <Line width="5.6in" /></div>
      <div style={row}>City: <Line width="3in" /> &nbsp; State: <Line width="0.6in" /> &nbsp; Zip Code: <Line width="1in" /></div>
      <div style={row}>Birthdate: <Line width="1.5in" /> &nbsp; Verify Birthdate: <Line width="1.8in" /></div>
      <div style={row}>SSN: <Line width="2in" /> &nbsp; Verify SSN: <Line width="2.3in" /></div>
      <div style={{ fontWeight: 700, fontSize: 10.5, marginTop: -4 }}>
        * Use CEPS physical address if the client DOES NOT have a permanent residence.
      </div>

      <Banner>Signature</Banner>
      <div style={{ fontSize: 9.5, lineHeight: 1.3 }}>{SIGNATURE_TEXT}</div>
      <div style={{ margin: "18px 0 6px", fontSize: 13 }}>
        Authorized Signature (Primary): <Line width="2.6in" /> &nbsp; Date: <Line width="1.8in" />
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <div style={{ border: "1.5px solid #000", padding: "3px 10px", fontSize: 12 }}>
          AM:<Line width="0.5in" /> Corp: <Line width="0.4in" />
        </div>
      </div>
      <PageFooter n={2} />
    </Page>
  );
}

export default function CEPSDirectDepositGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [clientName, setClientName] = useState(init.clientName || "");
  const [types, setTypes] = useState(init.types || {});
  const [query, setQuery] = useState("");

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "list-recent-ceps"],
    queryFn: () => base44.entities.Resident.list("-created_date", 500),
  });

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return (residents || [])
      .map((r) => ({ id: r.id, name: [r.first_name, r.last_name].filter(Boolean).join(" ").trim() }))
      .filter((r) => r.name && r.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [residents, query]);

  const { first, last } = splitName(clientName);
  const toggleType = (key) => setTypes((p) => ({ ...p, [key]: !p[key] }));

  // Plain-text rendition for Copy / Download / Save. Names and tick-boxes only.
  const generateContent = () => {
    const ticked = ACCOUNT_TYPES.filter((t) => types[t.key]).map((t) => t.label);
    return [
      "CEPS Direct Deposit and Paycard Information Form",
      `Form revised ${FORM_REVISED}`,
      "",
      `Client Name: ${clientName || "(blank)"}`,
      `Account type: ${ticked.length ? ticked.join(", ") : "(none ticked)"}`,
      "",
      "Routing number, account number, birthdate and SSN are left blank on the printed form for the client to complete by hand.",
      "Mail or fax with a voided check to: CEPS Sacramento, ATTN: Direct Deposit, 3111 Fulton Ave Ste 101, Sacramento, CA 95821, 916-348-1894",
    ].join("\n");
  };

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(
      generateContent,
      `CEPS Direct Deposit Form${clientName ? ` - ${clientName}` : ""}`,
      "ceps_direct_deposit",
      editingDocument,
      onBack,
      onSave,
    );

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader
        gradient="from-sky-700 to-sky-900"
        icon={Banknote}
        iconBg="bg-sky-500"
        title="CEPS Direct Deposit and Paycard Information Form"
        onBack={onBack}
        onCopy={handleCopy}
        onDownload={handleDownload}
        onPrint={handlePrint}
        onSave={() => handleSave({ clientName, types })}
        copyMessage={copyMessage}
      />

      {/* Print: US Letter, only the two form pages (same visibility technique as the Letterhead generator). */}
      <style>{`
        @page { size: letter portrait; margin: 0.5in; }
        @media print {
          html, body { background: #fff !important; }
          body * { visibility: hidden !important; }
          #ceps-form-root, #ceps-form-root * { visibility: visible !important; }
          #ceps-form-root { position: absolute; left: 0; top: 0; width: 100%; margin: 0; padding: 0; border: 0; box-shadow: none; }
          .ceps-no-print { display: none !important; }
          .ceps-page { min-height: 0 !important; height: 10in; page-break-after: always; break-after: page; }
          .ceps-page:last-child { page-break-after: auto; break-after: auto; }
        }
      `}</style>

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1 space-y-6 ceps-no-print">
            <SectionCard number="1" icon={Banknote} iconColor="bg-sky-600" title="Client">
              {!clientName ? (
                <div className="space-y-2">
                  <Label>Find a resident (optional)</Label>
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
                          onClick={() => { setClientName(m.name); setQuery(""); }}
                        >
                          {m.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
              <div className="space-y-2">
                <Label>Client name (prints on the form)</Label>
                <div className="flex gap-2">
                  <Input value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder="Or type a name" />
                  {clientName && (
                    <Button variant="outline" size="icon" onClick={() => setClientName("")} aria-label="Clear name">
                      <X className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              </div>
            </SectionCard>

            <SectionCard number="2" icon={Banknote} iconColor="bg-sky-600" title="Account type (top of page 2)">
              {ACCOUNT_TYPES.map((t) => (
                <label key={t.key} className="flex items-center gap-3 cursor-pointer text-sm">
                  <Checkbox checked={!!types[t.key]} onCheckedChange={() => toggleType(t.key)} />
                  {t.label}
                </label>
              ))}
            </SectionCard>

            <ImportantNotice color="amber">
              <Lock className="w-4 h-4 inline mr-1 -mt-0.5" />
              Routing number, account number, birthdate and SSN are always left blank. The client writes them in by
              hand. Nothing here collects or saves them.
            </ImportantNotice>
          </div>

          <div className="lg:col-span-2">
            <div className="flex items-center justify-between mb-3 ceps-no-print">
              <p className="text-sm text-gray-600">2 pages, US Letter. Mail or fax the signed form with a voided check.</p>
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
                <div id="ceps-form-root" className="mx-auto" style={{ maxWidth: "7.5in" }}>
                  <PageOne />
                  <div className="ceps-no-print" style={{ height: 24 }} />
                  <PageTwo clientName={clientName} first={first} last={last} types={types} />
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="CEPS form (text)" content={generateContent()} />
    </div>
  );
}
