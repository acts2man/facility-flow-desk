// @vitest-environment jsdom
// Document kinds and Remove on the Administrator Certificates screens, mounted for real in jsdom against an IN-MEMORY
// FIXTURE (the data module and the auth context are faked; the components, the gate and the rules are the real code).
// Fake names only. What this cannot show: row security or the remove function's own checks (the database part's
// rolled-back proof covers those). The Remove button is a screen convenience; the database decides.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;
window.HTMLElement.prototype.scrollIntoView = () => {};
globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };

const db = vi.hoisted(() => ({ role: "executive_director", calls: [], files: [], removeError: null, staffSummary: {} }));
const call = (name, ...args) => { db.calls.push([name, ...args]); };

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: db.role }) }));
vi.mock("@/lib/licensingItemsData", () => ({
  listAuthorDirectory: async (ids) => ({
    userById: Object.fromEntries(ids.map((id) => [id, { id, first_name: "Fixture", last_name: id === "exec-1" ? "Remover" : "Uploader", email: `${id}@example.test` }])),
    roleRows: [],
  }),
}));
vi.mock("@/lib/adminCertificatesData", () => ({
  listCertificateFiles: async (id) => { call("listCertificateFiles", id); return structuredClone(db.files.filter((f) => f.certificate_id === id)); },
  uploadCertificateObject: async (id, file) => {
    call("uploadCertificateObject", id, file.name);
    return { certificateId: id, storagePath: `${id}/1765600000000-${file.name}`, fileName: file.name, mimeType: file.type, sizeBytes: file.size };
  },
  recordCertificateFile: async (pending) => { call("recordCertificateFile", { ...pending }); return {}; },
  recordCertificateDocument: async (pending) => {
    call("recordCertificateDocument", { ...pending });
    db.files.push({ id: `doc-${db.files.length + 1}`, certificate_id: pending.certificateId, storage_path: pending.storagePath, file_name: pending.fileName,
      mime_type: pending.mimeType, size_bytes: pending.sizeBytes, uploaded_by: "uploader-1", uploaded_at: "2026-12-13T18:00:00Z",
      is_current: true, replaced_at: null, kind: pending.kind, note: pending.note?.trim() || null, removed_at: null });
    return {};
  },
  removeCertificateFile: async (id, reason) => {
    call("removeCertificateFile", id, reason);
    if (db.removeError) { const e = new Error("refused"); e.code = db.removeError; throw e; }
    const row = db.files.find((f) => f.id === id);
    Object.assign(row, { removed_at: "2026-12-13T19:00:00Z", removed_by: "exec-1", removed_reason: reason.trim(), is_current: false });
    return id;
  },
  openCertificateFile: async (row) => { call("openCertificateFile", row.id); },
  getSettings: async () => ({ id: 1, heads_up_days: 180, window_days: 90, due_days: 60, escalate_days: 30, late_fee_amount: 300 }),
  listFacilities: async () => [{ id: "f1", name: "Fixture Home One", home_number: "1" }],
  getStaffCertificateSummary: async (id) => { call("getStaffCertificateSummary", id); return structuredClone(db.staffSummary[id]); },
}));

import CertificateFiles from "@/components/admincerts/CertificateFiles.jsx";
import StaffAdminCertCard from "@/components/admincerts/StaffAdminCertCard.jsx";

const CERT = { id: "c-alpha", person_id: "p-alpha", cert_number: "FIX-1001" };
const PERSON = { id: "p-alpha", legal_name: "Testperson Alpha", staff_id: "s1" };
const row = (over) => ({
  certificate_id: "c-alpha", mime_type: "application/pdf", size_bytes: 2048, uploaded_by: "uploader-1", uploaded_at: "2026-12-01T20:00:00Z",
  is_current: true, replaced_at: null, kind: "certificate", note: null, removed_at: null, removed_by: null, removed_reason: null, ...over,
});
const CERT_ROW = row({ id: "f-cert", storage_path: "c-alpha/1-cert.pdf", file_name: "cert.pdf" });
const EMAIL_1 = row({ id: "f-mail1", storage_path: "c-alpha/2-mail1.pdf", file_name: "approval-1.pdf", kind: "approval_email", note: "dated Dec 2" });
const EMAIL_2 = row({ id: "f-mail2", storage_path: "c-alpha/3-mail2.pdf", file_name: "approval-2.pdf", kind: "approval_email", uploaded_at: "2026-12-05T20:00:00Z" });
const GONE = row({ id: "f-gone", storage_path: "c-alpha/4-gone.pdf", file_name: "wrong-person.pdf", kind: "exam_results", is_current: true,
  removed_at: "2026-12-10T20:00:00Z", removed_by: "exec-1", removed_reason: "belongs to someone else" });

let host; let root;
const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount(ui) {
  host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => { root.render(<QueryClientProvider client={qc}><Toaster /><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>); });
  await settle();
}
const press = async (el) => { await act(async () => { el.click(); }); await settle(); };
const $ = (id) => document.querySelector(`[data-testid="${id}"]`);
const $$ = (id) => [...document.querySelectorAll(`[data-testid="${id}"]`)];
const button = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const calls = (name) => db.calls.filter((c) => c[0] === name);
const typeInto = async (el, value) => {
  const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
  await act(async () => { el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); });
  await settle();
};
const chooseDoc = async (file) => {
  const input = $("add-document-input");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
};

beforeEach(() => { Object.assign(db, { role: "executive_director", calls: [], files: [], removeError: null, staffSummary: {} }); });
afterEach(async () => { await act(async () => { root?.unmount(); }); host?.remove(); document.body.innerHTML = ""; });

describe("history grouped by kind", () => {
  it("one heading per kind with a count, the certificate first, the note shown, Current only on the certificate", async () => {
    db.files = structuredClone([EMAIL_1, CERT_ROW, EMAIL_2]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    const groups = $$("doc-row").length;
    expect(groups).toBe(3);
    const headings = [...$("certificate-file-history").querySelectorAll("h4")].map((h) => h.textContent);
    expect(headings).toEqual(["Certificate (1)", "State approval email (2)"]);
    expect($("doc-group-approval_email").textContent).toContain("Note: dated Dec 2");
    expect($("doc-group-approval_email").textContent).not.toContain("Current");
    expect($("doc-group-certificate").textContent).toContain("Current");
    // newest approval email first
    expect([...$("doc-group-approval_email").querySelectorAll('[data-testid="doc-row"]')].map((li) => li.textContent.includes("approval-2.pdf"))).toEqual([true, false]);
  });
  it("View certificate opens the certificate, never another kind that is also current", async () => {
    db.files = structuredClone([EMAIL_1]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    expect(button("View certificate")).toBeUndefined();
    expect(button("Upload file")).toBeTruthy();
  });
  it("a removed document is not in the groups", async () => {
    db.files = structuredClone([CERT_ROW, GONE]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    expect($("doc-group-exam_results")).toBeNull();
    expect($("certificate-file-history").textContent).not.toContain("wrong-person.pdf");
  });
});

describe("Add document", () => {
  it("offers every kind except the certificate, takes a note, and adds through the document call (not the replace flow)", async () => {
    db.files = structuredClone([CERT_ROW]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    expect($("add-document-panel")).toBeNull();
    await press(button("Add document"));
    const options = [...$("add-document-kind").querySelectorAll("option")].map((o) => [o.value, o.textContent]);
    expect(options).toEqual([["approval_email", "State approval email"], ["exam_results", "Exam results"], ["mailing_receipt", "Mailing receipt"], ["other", "Other"]]);
    expect($("add-document-note").maxLength).toBe(200);
    expect($("add-document-input").getAttribute("accept")).toBe(".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg");
    await typeInto($("add-document-kind"), "mailing_receipt");
    await typeInto($("add-document-note"), " certified mail ");
    expect($("add-document-panel").textContent).toContain("186 characters left");
    await chooseDoc(new File(["x"], "receipt.png", { type: "image/png" }));
    expect(calls("recordCertificateFile")).toEqual([]);
    const [[, pending]] = calls("recordCertificateDocument");
    expect(pending).toMatchObject({ certificateId: "c-alpha", fileName: "receipt.png", kind: "mailing_receipt", note: " certified mail " });
    expect($("add-document-panel")).toBeNull();
    expect($("doc-group-mailing_receipt").textContent).toContain("Note: certified mail");
    expect($("doc-group-certificate").textContent).toContain("Current"); // the certificate stays current
  });
  it("the same kind can be added more than once", async () => {
    db.files = structuredClone([EMAIL_1]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    await press(button("Add document"));
    await chooseDoc(new File(["x"], "second.pdf", { type: "application/pdf" }));
    expect($("doc-group-approval_email").querySelectorAll('[data-testid="doc-row"]')).toHaveLength(2);
  });
  it("the file rules are the same: a wrong type is refused before anything is uploaded", async () => {
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    await press(button("Add document"));
    await chooseDoc(new File(["x"], "notes.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    expect(calls("uploadCertificateObject")).toEqual([]);
    expect($("certificate-file-problem")).toBeTruthy();
  });
  it("Cancel closes the panel without uploading", async () => {
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    await press(button("Add document"));
    await press(button("Cancel"));
    expect($("add-document-panel")).toBeNull();
    expect(calls("uploadCertificateObject")).toEqual([]);
  });
});

describe("Remove: who sees it", () => {
  for (const role of ["executive_director", "app_manager"]) {
    it(`${role} sees Remove on every document and the Removed list`, async () => {
      db.role = role;
      db.files = structuredClone([CERT_ROW, EMAIL_1, GONE]);
      await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
      expect($$("doc-remove")).toHaveLength(2);
      expect($("removed-docs")).toBeTruthy();
    });
  }
  for (const role of ["home_director", "compliance_manager", "office_manager", "accounting_manager", "home_overseer", "resident_services_coordinator", "caregiver", null]) {
    it(`${role ?? "a login with no role"} sees no Remove and no Removed list`, async () => {
      db.role = role;
      db.files = structuredClone([CERT_ROW, EMAIL_1, GONE]);
      await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
      expect($$("doc-remove")).toHaveLength(0);
      expect(button("Remove")).toBeUndefined();
      expect($("removed-docs")).toBeNull();
      expect(document.body.textContent).not.toContain("wrong-person.pdf");
      expect(document.body.textContent).not.toContain("belongs to someone else");
    });
  }
});

describe("Remove: the flow", () => {
  it("asks why, refuses a short reason on screen, then removes with the reason and hides the row", async () => {
    db.files = structuredClone([CERT_ROW, EMAIL_1]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    const mailRow = $("doc-group-approval_email").querySelector('[data-testid="doc-row"]');
    await press(mailRow.querySelector('[data-testid="doc-remove"]'));
    expect($("doc-remove-panel").textContent).toContain("The stored file is kept");
    await typeInto($("doc-remove-reason"), "abc");
    await press(button("Remove document"));
    expect($("doc-remove-error").textContent).toMatch(/at least 5/);
    expect(calls("removeCertificateFile")).toEqual([]);
    await typeInto($("doc-remove-reason"), "  duplicate upload  ");
    await press(button("Remove document"));
    expect(calls("removeCertificateFile")).toEqual([["removeCertificateFile", "f-mail1", "  duplicate upload  "]]);
    expect($("doc-group-approval_email")).toBeNull();
    expect($("removed-docs-toggle").textContent).toContain("Removed (1)");
  });
  it("removing the current certificate frees Upload file for a new certificate", async () => {
    db.files = structuredClone([CERT_ROW]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    expect(button("Replace file")).toBeTruthy();
    await press($("doc-remove"));
    await typeInto($("doc-remove-reason"), "scan was unreadable");
    await press(button("Remove document"));
    expect(button("Upload file")).toBeTruthy();
    expect(button("View certificate")).toBeUndefined();
    expect(document.body.textContent).toContain("No file uploaded yet");
  });
  it("a database refusal is said plainly and nothing disappears", async () => {
    db.files = structuredClone([CERT_ROW]);
    db.removeError = "42501";
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    await press($("doc-remove"));
    await typeInto($("doc-remove-reason"), "scan was unreadable");
    await press(button("Remove document"));
    expect($("doc-remove-error").textContent).toMatch(/Only an Executive Director or App Manager/);
    expect($("doc-group-certificate")).toBeTruthy();
  });
  it("Cancel leaves the document alone", async () => {
    db.files = structuredClone([CERT_ROW]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    await press($("doc-remove"));
    await press(button("Cancel"));
    expect($("doc-remove-panel")).toBeNull();
    expect(calls("removeCertificateFile")).toEqual([]);
  });
});

describe("Removed (n) list", () => {
  it("is collapsed at first, then shows file, kind, who, when and why, read only", async () => {
    db.files = structuredClone([CERT_ROW, GONE]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    expect($("removed-docs-toggle").textContent).toContain("Removed (1)");
    expect($("removed-docs-toggle").getAttribute("aria-expanded")).toBe("false");
    expect($("removed-docs-list")).toBeNull();
    await press($("removed-docs-toggle"));
    const list = $("removed-docs-list");
    expect(list.textContent).toContain("wrong-person.pdf · Exam results");
    expect(list.textContent).toContain("by Fixture Remover");
    expect(list.textContent).toMatch(/Removed .+ PT/);
    expect(list.textContent).toContain("Why: belongs to someone else");
    expect(list.querySelectorAll("button, a, input, textarea")).toHaveLength(0);
    expect(calls("openCertificateFile")).toEqual([]);
  });
  it("is not drawn when nothing was removed", async () => {
    db.files = structuredClone([CERT_ROW]);
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    expect($("removed-docs")).toBeNull();
  });
});

describe("staff page card", () => {
  const summary = (files) => ({
    people: [{ id: "p-alpha", legal_name: "Testperson Alpha" }],
    certs: [{ id: "c-alpha", person_id: "p-alpha", stage: "active", expiration_date: "2030-01-01" }],
    homes: [],
    files,
  });
  const link = () => $("staff-view-certificate");
  it("shows only the current certificate, not another kind that is also current", async () => {
    db.staffSummary = { s1: summary([EMAIL_1, CERT_ROW]) };
    await mount(<StaffAdminCertCard staffId="s1" />);
    await press(link().querySelector("button"));
    expect(calls("openCertificateFile")).toEqual([["openCertificateFile", "f-cert"]]);
  });
  it("shows no link when the only current file is an approval email", async () => {
    db.staffSummary = { s1: summary([EMAIL_1]) };
    await mount(<StaffAdminCertCard staffId="s1" />);
    expect(link()).toBeNull();
  });
  it("shows no link for a removed certificate (an old cached answer that still says current)", async () => {
    db.staffSummary = { s1: summary([{ ...CERT_ROW, removed_at: "2026-12-10T20:00:00Z", removed_reason: "wrong file" }]) };
    await mount(<StaffAdminCertCard staffId="s1" />);
    expect(link()).toBeNull();
  });
  it("has no Add document or Remove control", async () => {
    db.staffSummary = { s1: summary([CERT_ROW]) };
    await mount(<StaffAdminCertCard staffId="s1" />);
    const card = $("staff-admin-cert-card");
    expect(card.textContent).not.toMatch(/Add document|Remove/);
    expect(card.querySelectorAll("input, textarea, select")).toHaveLength(0);
  });
});
