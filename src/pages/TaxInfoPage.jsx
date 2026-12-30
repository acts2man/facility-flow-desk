// ============================================================================
// TaxInfoPage — /tax-info/<token>: an electronic Form W-9 for a person paid on
// a 1099 who has no CRM login.
//
// The one-time link token is the only identity. Nothing stored about the person
// is ever shown here (no name, tax ID or address): the page asks for the last
// name first (5 tries, then the link closes), then the W-9 fields, then the
// W-9 certification, signed by typing the legal name. A submission that
// disagrees with what the office already has is held for review and changes
// nothing; the page says only "received".
//
// Same isolation rules as the pay pages: no CRM providers, no Supabase client,
// no UI kit. It talks to one edge function (tax-info-portal) over plain fetch.
// ============================================================================

import React, { useEffect, useState } from "react";
import {
  CLASSIFICATIONS,
  TIN_TYPES,
  callTaxInfoPortal,
  nameKey,
  portalErrorText,
  taxInfoTokenFromPath,
  validateTin,
} from "@/lib/taxInfoRequests";

const S = {
  page: { minHeight: "100vh", background: "#f8fafc", fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif", color: "#0f172a", padding: "24px 12px" },
  card: { maxWidth: 640, margin: "0 auto", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 24 },
  h1: { fontSize: 22, fontWeight: 700, margin: "0 0 8px" },
  p: { fontSize: 15, lineHeight: 1.5, margin: "0 0 12px", color: "#334155" },
  label: { display: "block", fontSize: 14, fontWeight: 600, margin: "14px 0 4px" },
  hint: { fontSize: 13, color: "#64748b", margin: "2px 0 0" },
  input: { width: "100%", boxSizing: "border-box", fontSize: 16, padding: "10px 12px", border: "1px solid #cbd5e1", borderRadius: 8 },
  row: { display: "flex", gap: 8 },
  btn: { marginTop: 18, width: "100%", fontSize: 16, fontWeight: 600, padding: "12px 16px", borderRadius: 8, border: "none", background: "#0f766e", color: "#fff", cursor: "pointer" },
  btnOff: { background: "#94a3b8", cursor: "not-allowed" },
  err: { marginTop: 12, padding: "10px 12px", borderRadius: 8, background: "#fef2f2", color: "#991b1b", fontSize: 14 },
  cert: { whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.5, background: "#f1f5f9", borderRadius: 8, padding: 12, maxHeight: 260, overflowY: "auto" },
};

function Shell({ children }) {
  return (
    <div style={S.page}>
      <div style={S.card}>{children}</div>
    </div>
  );
}

function Field({ label, hint, children }) {
  return (
    <div>
      <label style={S.label}>{label}</label>
      {children}
      {hint ? <p style={S.hint}>{hint}</p> : null}
    </div>
  );
}

const EMPTY = {
  legal_name: "", business_name: "", classification: "individual", classification_other: "",
  exempt_payee_code: "", tin_type: "ssn", tin: "", street: "", city: "", state: "", zip: "",
  backup_withholding: false, certified: false, signature_name: "",
};

export default function TaxInfoPage() {
  const token = taxInfoTokenFromPath(window.location.pathname);
  const [stage, setStage] = useState("loading"); // loading | closed | name | form | done
  const [closedText, setClosedText] = useState("");
  const [cert, setCert] = useState({ text: "", version: "" });
  const [lastName, setLastName] = useState("");
  const [f, setF] = useState(EMPTY);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!token) {
      setClosedText(portalErrorText("not_found"));
      setStage("closed");
      return;
    }
    callTaxInfoPortal("open", { token }).then((r) => {
      if (r?.state === "open") {
        setCert({ text: r.cert_text || "", version: r.cert_version || "" });
        setStage("name");
      } else {
        setClosedText(
          r?.state === "used" ? "This form was already sent. Thank you. If something changed, ask the office for a new link."
          : r?.state === "closed" ? portalErrorText("link_closed")
          : r?.state === "expired" ? "This link has expired. Ask the office for a new one."
          : portalErrorText(r?.error || "not_found"),
        );
        setStage("closed");
      }
    });
  }, [token]);

  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));

  async function checkName(e) {
    e.preventDefault();
    setError("");
    if (!lastName.trim()) return setError("Enter your last name.");
    setBusy(true);
    const r = await callTaxInfoPortal("check_name", { token, last_name: lastName.trim() });
    setBusy(false);
    if (r?.ok) {
      if (r.is_business) setF((x) => ({ ...x, classification: "", tin_type: "ein" }));
      return setStage("form");
    }
    if (r?.error === "link_closed" || r?.error === "link_not_open") {
      setClosedText(portalErrorText(r.error));
      return setStage("closed");
    }
    setError(portalErrorText(r?.error) + (r?.tries_left != null ? ` Tries left: ${r.tries_left}.` : ""));
  }

  function localError() {
    if (!f.legal_name.trim()) return "legal_name_required";
    if (!f.classification) return "classification_required";
    const tinErr = validateTin(f.tin_type, f.tin);
    if (tinErr) return tinErr;
    if (!f.street.trim() || !f.city.trim() || !/^[A-Za-z]{2}$/.test(f.state.trim())) return "address_required";
    if (!/^\d{5}(-?\d{4})?$/.test(f.zip.trim())) return "zip_invalid";
    if (!f.certified || !f.signature_name.trim()) return "signature_required";
    if (nameKey(f.signature_name) !== nameKey(f.legal_name)) return "signature_must_match_name";
    if (file && file.size > 10 * 1024 * 1024) return "file_too_big";
    return null;
  }

  async function submit(e) {
    e.preventDefault();
    setError("");
    const code = localError();
    if (code) return setError(portalErrorText(code));
    setBusy(true);
    const payload = {
      token, last_name: lastName.trim(), ...f,
      state: f.state.trim().toUpperCase(),
      tin: f.tin.replace(/\D/g, ""),
      cert_version: cert.version,
      user_agent: navigator.userAgent.slice(0, 300),
    };
    const r = await callTaxInfoPortal("submit", payload, file);
    setBusy(false);
    if (r?.ok) return setStage("done");
    setError(portalErrorText(r?.error));
  }

  if (stage === "loading") return <Shell><p style={S.p}>Loading…</p></Shell>;
  if (stage === "closed") return <Shell><h1 style={S.h1}>Tax information form</h1><p style={S.p}>{closedText}</p></Shell>;
  if (stage === "done") {
    return (
      <Shell>
        <h1 style={S.h1}>Thank you</h1>
        <p style={S.p}>We received your tax information. You can close this page. If the office has a question, they will contact you.</p>
      </Shell>
    );
  }

  if (stage === "name") {
    return (
      <Shell>
        <h1 style={S.h1}>Tax information form (W-9)</h1>
        <p style={S.p}>We need your tax information to send your 1099 for this year. First, confirm who you are.</p>
        <form onSubmit={checkName}>
          <Field label="Your last name">
            <input style={S.input} value={lastName} onChange={(e) => setLastName(e.target.value)} autoComplete="family-name" />
          </Field>
          {error ? <div style={S.err}>{error}</div> : null}
          <button type="submit" disabled={busy} style={{ ...S.btn, ...(busy ? S.btnOff : null) }}>{busy ? "Checking…" : "Continue"}</button>
        </form>
      </Shell>
    );
  }

  return (
    <Shell>
      <h1 style={S.h1}>Form W-9: Request for Taxpayer Identification Number and Certification</h1>
      <p style={S.p}>Fill in every box. Your answers are encrypted, and the office sees only the last 4 digits of your tax ID.</p>
      <form onSubmit={submit}>
        <Field label="1. Name (as shown on your income tax return)">
          <input style={S.input} value={f.legal_name} onChange={set("legal_name")} autoComplete="name" />
        </Field>
        <Field label="2. Business name / disregarded entity name (if different)">
          <input style={S.input} value={f.business_name} onChange={set("business_name")} />
        </Field>
        <Field label="3. Federal tax classification">
          <select style={S.input} value={f.classification} onChange={set("classification")}>
            <option value="">Choose one</option>
            {CLASSIFICATIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </Field>
        {f.classification === "other" ? (
          <Field label="Describe the classification">
            <input style={S.input} value={f.classification_other} onChange={set("classification_other")} />
          </Field>
        ) : null}
        <Field label="4. Exempt payee code (if any)" hint="Most people leave this blank.">
          <input style={S.input} value={f.exempt_payee_code} onChange={set("exempt_payee_code")} maxLength={2} />
        </Field>
        <Field label="5. Street address (apt. or suite no.)">
          <input style={S.input} value={f.street} onChange={set("street")} autoComplete="street-address" />
        </Field>
        <div style={S.row}>
          <div style={{ flex: 2 }}>
            <Field label="6. City"><input style={S.input} value={f.city} onChange={set("city")} autoComplete="address-level2" /></Field>
          </div>
          <div style={{ flex: 1 }}>
            <Field label="State"><input style={S.input} value={f.state} onChange={set("state")} maxLength={2} placeholder="CA" autoComplete="address-level1" /></Field>
          </div>
          <div style={{ flex: 1.3 }}>
            <Field label="ZIP"><input style={S.input} value={f.zip} onChange={set("zip")} maxLength={10} inputMode="numeric" autoComplete="postal-code" /></Field>
          </div>
        </div>
        <Field label="Part I. Taxpayer identification number">
          <select style={S.input} value={f.tin_type} onChange={set("tin_type")}>
            {TIN_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </Field>
        <Field label="Number (9 digits)">
          <input style={S.input} value={f.tin} onChange={set("tin")} inputMode="numeric" autoComplete="off" maxLength={11} />
        </Field>
        <Field label="Signed paper W-9 (optional)" hint="If you already have a signed W-9, you can attach it (PDF or photo, up to 10 MB).">
          <input type="file" accept="application/pdf,image/jpeg,image/png,image/heic,image/heif,image/webp" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        </Field>

        <label style={S.label}>Part II. Certification</label>
        <div style={S.cert}>{cert.text}</div>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 12, fontSize: 14 }}>
          <input type="checkbox" checked={f.backup_withholding} onChange={set("backup_withholding")} style={{ marginTop: 3 }} />
          <span>The IRS has told me I am currently subject to backup withholding (this crosses out item 2 above).</span>
        </label>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 12, fontSize: 14 }}>
          <input type="checkbox" checked={f.certified} onChange={set("certified")} style={{ marginTop: 3 }} />
          <span>Under penalties of perjury, I certify the statements above.</span>
        </label>
        <Field label="Signature: type your name exactly as on line 1" hint={`Signed electronically on ${new Date().toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" })}.`}>
          <input style={S.input} value={f.signature_name} onChange={set("signature_name")} autoComplete="off" />
        </Field>
        {error ? <div style={S.err}>{error}</div> : null}
        <button type="submit" disabled={busy} style={{ ...S.btn, ...(busy ? S.btnOff : null) }}>{busy ? "Sending…" : "Sign and send"}</button>
      </form>
    </Shell>
  );
}
