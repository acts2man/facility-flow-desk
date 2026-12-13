// @vitest-environment jsdom
// Certificate files on the Administrator Certificates screens, mounted for real in jsdom against an IN-MEMORY FIXTURE
// (the data module and the auth context are faked; the components and the file rules are the real code). Fake names only.
// What this shows: what the screens paint, which calls they make, and in which order. What it cannot show: a real
// upload to storage, a real signed link, row security, or the database's stamps - those belong to the database part.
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

const db = vi.hoisted(() => ({
  role: "executive_director", calls: [], files: [], listError: null, uploadError: null, recordErrors: [], openError: null, staffSummary: {},
}));
const call = (name, ...args) => { db.calls.push([name, ...args]); };

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: db.role }) }));
vi.mock("@/lib/licensingItemsData", () => ({
  listAuthorDirectory: async (ids) => {
    call("listAuthorDirectory", ids);
    return { userById: Object.fromEntries(ids.map((id) => [id, { id, first_name: "Fixture", last_name: "Uploader", email: "u@example.test" }])), roleRows: [] };
  },
}));
vi.mock("@/lib/adminCertificatesData", () => ({
  listCertificateFiles: async (id) => {
    call("listCertificateFiles", id);
    if (db.listError) throw new Error(db.listError);
    return structuredClone(db.files.filter((f) => f.certificate_id === id));
  },
  uploadCertificateObject: async (id, file) => {
    call("uploadCertificateObject", id, file.name);
    if (db.uploadError) throw new Error(db.uploadError);
    return { certificateId: id, storagePath: `${id}/1765600000000-${file.name}`, fileName: file.name, mimeType: file.type, sizeBytes: file.size };
  },
  // Stands in for the two database writes: the old current row becomes replaced, the new one becomes current.
  recordCertificateFile: async (pending) => {
    call("recordCertificateFile", { ...pending });
    const failure = db.recordErrors.shift();
    if (failure) { const e = new Error(failure); e.storagePath = pending.storagePath; throw e; }
    const old = db.files.find((f) => f.certificate_id === pending.certificateId && f.is_current);
    if (old) { old.is_current = false; old.replaced_at = "2026-12-13T18:00:00Z"; pending.replacedPrevious = true; }
    db.files.push({
      id: `file-${db.files.length + 1}`, certificate_id: pending.certificateId, storage_path: pending.storagePath, file_name: pending.fileName,
      mime_type: pending.mimeType, size_bytes: pending.sizeBytes, uploaded_by: "uploader-1", uploaded_at: "2026-12-13T18:00:00Z", is_current: true, replaced_at: null,
    });
    return {};
  },
  openCertificateFile: async (row) => { call("openCertificateFile", row.id, row.storage_path); if (db.openError) throw new Error(db.openError); },
  getStaffCertificateSummary: async (id) => { call("getStaffCertificateSummary", id); return structuredClone(db.staffSummary[id] || { people: [], certs: [], homes: [], files: [] }); },
  getSettings: async () => ({ id: 1, heads_up_days: 180, window_days: 90, due_days: 60, escalate_days: 30, late_fee_amount: 300 }),
  listFacilities: async () => [{ id: "f1", name: "Fixture Home One", home_number: "1" }],
}));

import CertificateFiles from "@/components/admincerts/CertificateFiles.jsx";
import StaffAdminCertCard from "@/components/admincerts/StaffAdminCertCard.jsx";
import CertificateFields, { emptyCertForm, certToForm } from "@/components/admincerts/CertificateFields.jsx";

const CERT = { id: "c-alpha", person_id: "p-alpha", cert_number: "FIX-1001" };
const STAFF_PERSON = { id: "p-alpha", legal_name: "Testperson Alpha", staff_id: "s1" };
const LOGIN_ONLY_PERSON = { id: "p-bravo", legal_name: "Testperson Bravo", staff_id: null, user_profile_id: "u2" };
const currentRow = (over = {}) => ({
  id: "file-cur", certificate_id: "c-alpha", storage_path: "c-alpha/1765000000000-current.pdf", file_name: "current.pdf", mime_type: "application/pdf",
  size_bytes: 204800, uploaded_by: "uploader-1", uploaded_at: "2026-12-01T20:00:00Z", is_current: true, replaced_at: null, ...over,
});
const replacedRow = () => currentRow({
  id: "file-old", storage_path: "c-alpha/1764000000000-older.png", file_name: "older.png", mime_type: "image/png", size_bytes: 1024,
  uploaded_at: "2026-11-01T20:00:00Z", is_current: false, replaced_at: "2026-12-01T20:00:00Z",
});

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
const section = () => document.querySelector('[data-testid="certificate-files"]');
const button = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const calls = (name) => db.calls.filter((c) => c[0] === name);
const makeFile = (name, type, size) => {
  const f = new File(["x"], name, { type });
  if (size != null) Object.defineProperty(f, "size", { value: size });
  return f;
};
const choose = async (file) => {
  const input = document.querySelector('[data-testid="certificate-file-input"]');
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
};
const problem = () => document.querySelector('[data-testid="certificate-file-problem"]');

beforeEach(() => { Object.assign(db, { role: "executive_director", calls: [], files: [], listError: null, uploadError: null, recordErrors: [], openError: null, staffSummary: {} }); });
afterEach(async () => { await act(async () => { root?.unmount(); }); host?.remove(); document.body.innerHTML = ""; });

describe("certificate card: no file yet", () => {
  it("says so, offers Upload file, and states the limits", async () => {
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    expect(section().textContent).toContain("No file uploaded yet");
    expect(button("Upload file")).toBeTruthy();
    expect(button("View certificate")).toBeUndefined();
    expect(section().textContent).toContain("PDF, PNG or JPEG, up to 10 MB.");
    expect(document.querySelector('[data-testid="certificate-file-history"]')).toBeNull();
    const input = document.querySelector('[data-testid="certificate-file-input"]');
    expect(input.getAttribute("accept")).toBe(".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg");
    expect(input.multiple).toBe(false);
  });
  it("tells a person with a staff record that the file also shows on the staff page", async () => {
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    expect(section().textContent).toContain("also shows as a View certificate link on this person's staff page");
  });
  it("tells a login-only person (no staff record) that the file shows on this tab only", async () => {
    await mount(<CertificateFiles person={LOGIN_ONLY_PERSON} certificate={CERT} />);
    expect(section().textContent).toContain("This person has no staff record, so the files show on this tab only.");
  });
});

describe("certificate card: the browser checks type and size before anything is sent", () => {
  it("refuses a Word document", async () => {
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    await choose(makeFile("cert.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
    expect(problem().textContent).toContain("Use a PDF, PNG or JPEG");
    expect(calls("uploadCertificateObject")).toEqual([]);
    expect(calls("recordCertificateFile")).toEqual([]);
  });
  it("refuses a file over 10 MB and says how big it is", async () => {
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    await choose(makeFile("big.pdf", "application/pdf", 11 * 1024 * 1024));
    expect(problem().textContent).toContain("11.0 MB");
    expect(problem().textContent).toContain("The limit is 10 MB");
    expect(calls("uploadCertificateObject")).toEqual([]);
  });
});

describe("certificate card: uploading and replacing", () => {
  it("first upload: stores the file, then adds its record, then shows it as the current file", async () => {
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    await choose(makeFile("new cert.pdf", "application/pdf", 5000));
    expect(db.calls.map((c) => c[0]).filter((n) => n === "uploadCertificateObject" || n === "recordCertificateFile")).toEqual(["uploadCertificateObject", "recordCertificateFile"]);
    expect(calls("uploadCertificateObject")[0]).toEqual(["uploadCertificateObject", "c-alpha", "new cert.pdf"]);
    expect(calls("recordCertificateFile")[0][1].storagePath).toBe("c-alpha/1765600000000-new cert.pdf");
    expect(problem()).toBeNull();
    expect(document.body.textContent).toContain("Certificate file uploaded");
    expect(section().textContent).toContain("new cert.pdf");
    expect(button("Replace file")).toBeTruthy();
    expect(button("View certificate")).toBeTruthy();
  });

  it("replacing: the new file becomes current and the old one stays in the history as replaced", async () => {
    db.files = [currentRow()];
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    expect(button("Replace file")).toBeTruthy();
    await choose(makeFile("renewed.jpg", "image/jpeg", 7000));
    expect(document.body.textContent).toContain("Certificate file replaced");
    const items = [...document.querySelectorAll('[data-testid="certificate-file-history"] li')].map((li) => li.textContent);
    expect(items).toHaveLength(2);
    expect(items[0]).toContain("renewed.jpg");
    expect(items[0]).toContain("Current");
    expect(items[1]).toContain("current.pdf");
    expect(items[1]).toContain("Replaced");
    expect(items[1]).not.toContain("Current");
  });

  it("history shows file name, size, upload date in Pacific time, who uploaded, and the replaced date", async () => {
    db.files = [currentRow(), replacedRow()];
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    const items = [...document.querySelectorAll('[data-testid="certificate-file-history"] li')].map((li) => li.textContent);
    expect(items[0]).toContain("current.pdf");
    expect(items[0]).toContain("200 KB");
    expect(items[0]).toMatch(/Uploaded .*Dec 1, 2026.* PT by Fixture Uploader/);
    expect(items[0]).toContain("Current");
    expect(items[1]).toContain("older.png");
    expect(items[1]).toMatch(/Uploaded .*Nov 1, 2026/);
    expect(items[1]).toMatch(/Replaced .*Dec 1, 2026.* PT/);
    expect(calls("listAuthorDirectory")[0][1]).toEqual(["uploader-1"]);
  });

  it("there is no control that removes a file for a seat that is not an executive (Remove is covered in adminCertDocKinds.dom.test.jsx)", async () => {
    db.role = "home_director";
    db.files = [currentRow(), replacedRow()];
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    const labels = [...section().querySelectorAll("button")].map((b) => b.textContent.trim().toLowerCase());
    expect(labels.some((l) => /delete|remove|trash/.test(l))).toBe(false);
  });
});

describe("certificate card: when something fails", () => {
  it("storage refuses the upload: a plain message, and no record is written", async () => {
    db.uploadError = "The file did not upload: new row violates row-level security policy";
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    await choose(makeFile("a.pdf", "application/pdf", 10));
    expect(problem().textContent).toContain("The file did not upload");
    expect(calls("recordCertificateFile")).toEqual([]);
    expect(button("Try saving the record again")).toBeUndefined();
  });

  it("the record fails after the upload: the message names what is left in storage, and Try again repeats only the record", async () => {
    db.recordErrors = ['The file uploaded, but its record was not saved (network error). The uploaded file is in storage at "c-alpha/1765600000000-a.pdf" with no record pointing to it. Press "Try saving the record again".'];
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    await choose(makeFile("a.pdf", "application/pdf", 10));
    expect(problem().getAttribute("role")).toBe("alert");
    expect(problem().textContent).toContain('in storage at "c-alpha/1765600000000-a.pdf"');
    expect(button("Upload file").disabled).toBe(true); // a second upload would leave a second unrecorded file
    await press(button("Try saving the record again"));
    expect(calls("uploadCertificateObject")).toHaveLength(1);
    expect(calls("recordCertificateFile")).toHaveLength(2);
    expect(calls("recordCertificateFile")[1][1].storagePath).toBe("c-alpha/1765600000000-a.pdf");
    expect(problem()).toBeNull();
    expect(section().textContent).toContain("a.pdf");
  });

  it("the file list cannot be read (for example the table is not there yet): says so and offers no upload", async () => {
    db.listError = "relation \"public.admin_cert_file\" does not exist";
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    expect(section().textContent).toContain("Certificate files are not available right now.");
    expect(section().textContent).not.toContain("does not exist");
    expect(button("Upload file")).toBeUndefined();
    expect(document.querySelector('[data-testid="certificate-file-input"]')).toBeNull();
  });
});

describe("certificate card: opening a file", () => {
  it("View certificate opens the CURRENT file through the signed-link call", async () => {
    db.files = [currentRow(), replacedRow()];
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    await press(button("View certificate"));
    expect(calls("openCertificateFile")).toEqual([["openCertificateFile", "file-cur", "c-alpha/1765000000000-current.pdf"]]);
  });
  it("a replaced file in the history opens the same way", async () => {
    db.files = [currentRow(), replacedRow()];
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    await press([...section().querySelectorAll("li button")].find((b) => b.textContent.includes("older.png")));
    expect(calls("openCertificateFile")[0]).toEqual(["openCertificateFile", "file-old", "c-alpha/1764000000000-older.png"]);
  });
  it("no file is ever an ordinary link: the only anchor allowed is the older saved link", async () => {
    db.files = [currentRow()];
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    expect(section().querySelectorAll("a")).toHaveLength(0);
  });
  it("says so when the link cannot be made", async () => {
    db.files = [currentRow()];
    db.openError = "Object not found";
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    await press(button("View certificate"));
    expect(document.body.textContent).toContain("Could not open the file");
  });
});

describe("the old free-text link", () => {
  it("is still readable when a certificate has one, as a plain link, with no box to edit it", async () => {
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={{ ...CERT, certificate_file_url: "https://example.test/old-scan" }} />);
    const a = section().querySelector("a");
    expect(a.getAttribute("href")).toBe("https://example.test/old-scan");
    expect(section().textContent).toContain("An older link was saved on this certificate");
    expect(section().querySelectorAll('input[type="text"], input:not([type]), textarea')).toHaveLength(0);
  });
  it("is not mentioned when there is none", async () => {
    await mount(<CertificateFiles person={STAFF_PERSON} certificate={CERT} />);
    expect(section().textContent).not.toContain("older link");
  });
  it("the certificate form has no file link box and does not carry the column", async () => {
    const form = certToForm({ cert_number: "FIX-1", certificate_file_url: "https://example.test/old-scan" });
    expect(form).not.toHaveProperty("certificate_file_url");
    expect(emptyCertForm()).not.toHaveProperty("certificate_file_url");
    await mount(<CertificateFields form={form} setForm={() => {}} />);
    expect(document.body.textContent).not.toContain("Certificate file link");
    expect(document.querySelector("#cert-file")).toBeNull();
    expect(document.querySelector("#cert-number").value).toBe("FIX-1");
  });
});

describe("staff page card: View certificate (read-only)", () => {
  const summary = (files) => ({
    people: [{ id: "p-alpha", legal_name: "Testperson Alpha" }],
    certs: [{ id: "c-alpha", person_id: "p-alpha", stage: "active", expiration_date: "2030-01-01" }],
    homes: [],
    files,
  });
  const link = () => document.querySelector('[data-testid="staff-view-certificate"]');

  it("shows the link when the certificate has a current file, and opens it through the signed-link call", async () => {
    db.staffSummary = { s1: summary([currentRow()]) };
    await mount(<StaffAdminCertCard staffId="s1" />);
    expect(link().textContent).toContain("View certificate");
    await press(link().querySelector("button"));
    expect(calls("openCertificateFile")).toEqual([["openCertificateFile", "file-cur", "c-alpha/1765000000000-current.pdf"]]);
  });
  it("has no upload or replace control: uploading happens on the tab only", async () => {
    db.staffSummary = { s1: summary([currentRow()]) };
    await mount(<StaffAdminCertCard staffId="s1" />);
    const card = document.querySelector('[data-testid="staff-admin-cert-card"]');
    expect(card.querySelectorAll("input")).toHaveLength(0);
    expect(card.textContent).not.toMatch(/Upload|Replace/);
  });
  it("shows no link when there is no current file (or the files could not be read)", async () => {
    db.staffSummary = { s1: summary([]) };
    await mount(<StaffAdminCertCard staffId="s1" />);
    expect(document.querySelector('[data-testid="staff-admin-cert-card"]')).toBeTruthy();
    expect(link()).toBeNull();
  });
  it("still renders for a summary with no files key at all (an older cached answer)", async () => {
    const s = summary([]); delete s.files;
    db.staffSummary = { s1: s };
    await mount(<StaffAdminCertCard staffId="s1" />);
    expect(document.querySelector('[data-testid="staff-admin-cert-card"]')).toBeTruthy();
    expect(link()).toBeNull();
  });
  it("ignores a file that belongs to another certificate or is not current", async () => {
    db.staffSummary = { s1: summary([currentRow({ certificate_id: "c-other" }), replacedRow()]) };
    await mount(<StaffAdminCertCard staffId="s1" />);
    expect(link()).toBeNull();
  });
  it("fails quietly when the file cannot be opened: one small line, no error box", async () => {
    db.staffSummary = { s1: summary([currentRow()]) };
    db.openError = "Object not found";
    await mount(<StaffAdminCertCard staffId="s1" />);
    await press(link().querySelector("button"));
    expect(link().textContent).toContain("The file could not be opened.");
    const card = document.querySelector('[data-testid="staff-admin-cert-card"]');
    expect(card.querySelector('[role="alert"]')).toBeNull();
    expect(card.textContent).not.toContain("Object not found"); // the technical reason is not shown on the staff page
  });
  for (const role of ["accounting_manager", "home_overseer", "caregiver", "placement_agent", null]) {
    it(`shows nothing and asks for nothing for ${role ?? "a login with no role"}`, async () => {
      db.role = role;
      db.staffSummary = { s1: summary([currentRow()]) };
      await mount(<StaffAdminCertCard staffId="s1" />);
      expect(document.querySelector('[data-testid="staff-admin-cert-card"]')).toBeNull();
      expect(link()).toBeNull();
      expect(db.calls).toEqual([]);
    });
  }
});
