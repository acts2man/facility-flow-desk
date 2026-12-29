// @vitest-environment jsdom
// More than one document per certificate, Remove (executives), and the editable packet checklist, mounted for real in
// jsdom against an IN-MEMORY FIXTURE (the data module and the auth context are faked; the components and the rules are
// the real code). Fake names only.
// What this shows: what each role sees, which calls the screens make and with what. What it cannot show: row security,
// the database's stamps and refusals, a real upload or a real signed link (the database part's rolled-back proof covers
// those), or how the page looks (see the screenshots in the pull request).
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
  role: "executive_director", calls: [], files: [], template: [], templateError: null, removeError: null, recordErrors: [], items: [],
}));
const call = (name, ...args) => { db.calls.push([name, ...args]); };

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: db.role }) }));
vi.mock("@/lib/licensingItemsData", () => ({
  listAuthorDirectory: async (ids) => ({
    userById: Object.fromEntries(ids.map((id) => [id, { id, first_name: "Fixture", last_name: "Person", email: "u@example.test" }])), roleRows: [],
  }),
}));
vi.mock("@/lib/adminCertificatesData", () => ({
  listCertificateFiles: async (id) => structuredClone(db.files.filter((f) => f.certificate_id === id)),
  uploadCertificateObject: async (id, file, opts) => {
    call("uploadCertificateObject", id, file.name, opts);
    return { certificateId: id, storagePath: `${id}/1765600000000-${file.name}`, fileName: file.name, mimeType: file.type, sizeBytes: file.size, kind: opts?.kind || "certificate", note: opts?.note?.trim() || null };
  },
  recordCertificateFile: async (pending) => { call("recordCertificateFile", { ...pending }); return {}; },
  removeCertificateFile: async (id, reason) => {
    call("removeCertificateFile", id, reason);
    if (db.removeError) throw new Error(db.removeError);
    return { id };
  },
  openCertificateFile: async () => {},
  listPacketTemplate: async () => { call("listPacketTemplate"); if (db.templateError) throw new Error(db.templateError); return structuredClone(db.template); },
  addPacketTemplateItem: async (kind, label) => { call("addPacketTemplateItem", kind, label); return {}; },
  updatePacketTemplateItem: async (id, fields) => { call("updatePacketTemplateItem", id, fields); return {}; },
  savePacketItems: async (id, changes) => { call("savePacketItems", id, changes); return []; },
}));

import CertificateFiles from "@/components/admincerts/CertificateFiles.jsx";
import PacketChecklist from "@/components/admincerts/PacketChecklist.jsx";
import { PACKET_LISTS, TEMPLATE_KIND_BY_LIST } from "@/lib/adminCertificates";

const CERT = { id: "c-alpha", person_id: "p-alpha", cert_number: "FIX-1001" };
const PERSON = { id: "p-alpha", legal_name: "Testperson Alpha", staff_id: "s1" };
const row = (over) => ({
  id: "f1", certificate_id: "c-alpha", storage_path: "c-alpha/1-a.pdf", file_name: "a.pdf", mime_type: "application/pdf", size_bytes: 2048,
  uploaded_by: "u1", uploaded_at: "2026-12-01T20:00:00Z", is_current: true, replaced_at: null, kind: "certificate", note: null,
  removed_at: null, removed_by: null, removed_reason: null, ...over,
});
const seeded = () => Object.entries(PACKET_LISTS).flatMap(([list, def]) => def.items.map((i, n) => ({
  id: `t-${list}-${i.key}`, kind: TEMPLATE_KIND_BY_LIST[list], item_key: i.key, label: i.label, sort_order: (n + 1) * 10, hidden: false,
})));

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
const button = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const byLabel = (label) => document.querySelector(`[aria-label="${label}"]`);
const calls = (name) => db.calls.filter((c) => c[0] === name);
const typeInto = async (el, value) => {
  const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
  await settle();
};
const choose = async (testId, file) => {
  const input = document.querySelector(`[data-testid="${testId}"]`);
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
};
const makeFile = (name, type) => new File(["x"], name, { type });

beforeEach(() => { Object.assign(db, { role: "executive_director", calls: [], files: [], template: seeded(), templateError: null, removeError: null, recordErrors: [] }); });
afterEach(async () => { await act(async () => { root?.unmount(); }); host?.remove(); document.body.innerHTML = ""; });

const EXEC_ROLES = ["executive_director", "app_manager"];
const NON_EXEC_FIVE = ["home_director", "compliance_manager", "office_manager"];

describe("Add document", () => {
  it("offers the five kinds, an optional note and a file picker, and sends kind and note with the file", async () => {
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    await press(button("Add document"));
    const kinds = [...document.querySelector('[data-testid="add-document-kind"]').options].map((o) => o.textContent);
    expect(kinds).toEqual(["Certificate", "Approval email", "Exam results", "Mailing receipt", "Other"]);
    await typeInto(document.querySelector('[data-testid="add-document-note"]'), "  sent by the licensing analyst  ");
    await choose("document-file-input", makeFile("email.pdf", "application/pdf"));
    expect(calls("uploadCertificateObject")[0].slice(1)).toEqual(["c-alpha", "email.pdf", { kind: "approval_email", note: "  sent by the licensing analyst  " }]);
    expect(calls("recordCertificateFile")[0][1]).toMatchObject({ kind: "approval_email", note: "sent by the licensing analyst" });
  });
  it("refuses a Word file and a note over 200 characters before anything is sent", async () => {
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    await press(button("Add document"));
    await choose("document-file-input", makeFile("a.docx", "application/msword"));
    expect(document.querySelector('[data-testid="certificate-file-problem"]').textContent).toContain("Use a PDF, PNG or JPEG");
    await press(button("Add document"));
    await typeInto(document.querySelector('[data-testid="add-document-note"]'), "n".repeat(200));
    expect(document.querySelector('[data-testid="add-document-note"]').maxLength).toBe(200);
    expect(calls("uploadCertificateObject")).toEqual([]);
  });
  it("every one of the five seats can add a document", async () => {
    for (const role of [...EXEC_ROLES, ...NON_EXEC_FIVE]) {
      db.role = role;
      await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
      expect(button("Add document"), role).toBeTruthy();
      await act(async () => { root.unmount(); }); host.remove(); document.body.innerHTML = "";
    }
  });
});

describe("history grouped by kind", () => {
  it("shows a heading per kind that has documents, the note, and the current certificate file as Current", async () => {
    db.files = [
      row({ id: "c1" }),
      row({ id: "e1", kind: "approval_email", file_name: "mail1.pdf", note: "first approval email" }),
      row({ id: "e2", kind: "approval_email", file_name: "mail2.pdf", uploaded_at: "2026-12-02T20:00:00Z" }),
      row({ id: "r1", kind: "mailing_receipt", file_name: "receipt.png", mime_type: "image/png" }),
    ];
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    const groups = [...document.querySelectorAll('[data-testid^="file-group-"]')].map((g) => g.getAttribute("data-testid"));
    expect(groups).toEqual(["file-group-certificate", "file-group-approval_email", "file-group-mailing_receipt"]);
    const emails = document.querySelector('[data-testid="file-group-approval_email"]');
    expect(emails.querySelectorAll("li")).toHaveLength(2);
    expect(emails.textContent).toContain("first approval email");
    expect(emails.textContent.indexOf("mail2.pdf")).toBeLessThan(emails.textContent.indexOf("mail1.pdf")); // newest first
  });
  it("the header names only the current certificate-kind file, not an approval email", async () => {
    db.files = [row({ id: "e1", kind: "approval_email", file_name: "mail1.pdf" })];
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    expect(document.querySelector('[data-testid="certificate-files"]').textContent).toContain("No file uploaded yet");
    expect(button("View certificate")).toBeUndefined();
  });
});

describe("Remove (executives only)", () => {
  it.each(EXEC_ROLES)("%s sees Remove on each document and the Removed list", async (role) => {
    db.role = role;
    db.files = [row(), row({ id: "gone", file_name: "wrong.pdf", kind: "other", removed_at: "2026-12-05T18:00:00Z", removed_by: "u9", removed_reason: "uploaded to the wrong person", is_current: true })];
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    expect(byLabel("Remove a.pdf")).toBeTruthy();
    const removed = document.querySelector('[data-testid="removed-documents"]');
    expect(removed.textContent).toContain("Removed (1)");
    expect(removed.textContent).toContain("wrong.pdf");
    expect(removed.textContent).toContain("uploaded to the wrong person");
    expect(removed.textContent).toContain("Fixture Person");
    expect(removed.hasAttribute("open")).toBe(false); // collapsed
    // a removed document is not in the normal history
    expect(document.querySelector('[data-testid="certificate-file-history"]').textContent).not.toContain("wrong.pdf");
  });
  it.each([...NON_EXEC_FIVE, "accounting_manager", "home_overseer", "placement_agent", null])("%s sees no Remove button and no Removed list", async (role) => {
    db.role = role;
    db.files = [row(), row({ id: "gone", file_name: "wrong.pdf", kind: "other", removed_at: "2026-12-05T18:00:00Z", removed_by: "u9", removed_reason: "uploaded to the wrong person" })];
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    expect(byLabel("Remove a.pdf")).toBeNull();
    expect([...document.querySelectorAll("button")].some((b) => /remove/i.test(b.textContent))).toBe(false);
    expect(document.querySelector('[data-testid="removed-documents"]')).toBeNull();
    expect(document.body.textContent).not.toContain("uploaded to the wrong person");
  });
  it("asks for a reason of 5 to 200 characters and sends the reason only", async () => {
    db.files = [row()];
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    await press(byLabel("Remove a.pdf"));
    await press(button("Remove document"));
    expect(document.querySelector('[data-testid="remove-panel"]').textContent).toContain("Say why");
    await typeInto(document.querySelector('[data-testid="remove-reason"]'), "abcd");
    await press(button("Remove document"));
    expect(document.querySelector('[data-testid="remove-panel"]').textContent).toContain("at least 5");
    expect(calls("removeCertificateFile")).toEqual([]);
    await typeInto(document.querySelector('[data-testid="remove-reason"]'), "uploaded to the wrong person");
    await press(button("Remove document"));
    expect(calls("removeCertificateFile")).toEqual([["removeCertificateFile", "f1", "uploaded to the wrong person"]]);
  });
  it("shows the database's refusal and keeps the panel open", async () => {
    db.removeError = "The document was not removed. You may not have permission, or it was already removed.";
    db.files = [row()];
    await mount(<CertificateFiles person={PERSON} certificate={CERT} />);
    await press(byLabel("Remove a.pdf"));
    await typeInto(document.querySelector('[data-testid="remove-reason"]'), "uploaded to the wrong person");
    await press(button("Remove document"));
    expect(document.querySelector('[data-testid="remove-panel"]').textContent).toContain("was not removed");
  });
});

describe("packet checklist from the table", () => {
  it("shows the labels, never the grey key text, and hides hidden items", async () => {
    db.template = seeded().map((t) => (t.item_key === "lic_508" ? { ...t, hidden: true } : t));
    await mount(<PacketChecklist certificateId="c-alpha" rows={[]} />);
    const text = document.querySelector('[data-testid="packet-new"]').textContent;
    expect(text).toContain("Fee check");
    expect(text).not.toContain("LIC 508");
    for (const k of ["fee_check", "lic_9214_filled", "congratulatory_letter_copy"]) expect(document.body.textContent).not.toContain(k);
  });
  it("falls back to the built-in list when the table cannot be read", async () => {
    db.templateError = "relation does not exist";
    await mount(<PacketChecklist certificateId="c-alpha" rows={[]} />);
    expect(document.querySelector('[data-testid="packet-new"]').textContent).toContain("LIC 508");
    expect(button("Edit checklist")).toBeUndefined();
  });
  it("keeps an old tick on an item an executive has since hidden (the tick is not rewritten)", async () => {
    db.template = seeded().map((t) => (t.item_key === "lic_508" ? { ...t, hidden: true } : t));
    const stored = [{ item_key: "new:lic_508", done: true, done_at: "2026-01-02T00:00:00Z" }, { item_key: "new:fee_check", done: false }];
    await mount(<PacketChecklist certificateId="c-alpha" rows={stored} />);
    await press(byLabel("New certificate: Fee check"));
    await press(document.querySelector('[data-testid="packet-new"]').querySelector("button:not([role=checkbox])"));
    const [, , changes] = calls("savePacketItems")[0];
    expect(changes.map((c) => c.item_key)).toEqual(["new:fee_check"]); // nothing is written for the hidden, ticked item
  });
});

describe("Edit checklist (executives only)", () => {
  it.each(EXEC_ROLES)("%s gets the button and the editor", async (role) => {
    db.role = role;
    await mount(<PacketChecklist certificateId="c-alpha" rows={[]} />);
    await press(button("Edit checklist"));
    expect(document.querySelector('[data-testid="packet-template-editor"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="editor-new"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="editor-renewal"]')).toBeTruthy();
  });
  it.each([...NON_EXEC_FIVE, "accounting_manager", "home_overseer", "placement_agent", null])("%s gets no Edit checklist button", async (role) => {
    db.role = role;
    await mount(<PacketChecklist certificateId="c-alpha" rows={[]} />);
    expect(button("Edit checklist")).toBeUndefined();
    expect(document.querySelector('[data-testid="packet-template-editor"]')).toBeNull();
  });
  it("adds, renames, hides, shows and moves, each as one call that names only the allowed fields", async () => {
    await mount(<PacketChecklist certificateId="c-alpha" rows={[]} />);
    await press(button("Edit checklist"));
    const ed = document.querySelector('[data-testid="editor-renewal"]');
    // add
    await typeInto(ed.querySelector('input[placeholder="New item"]'), "  Photo ID copy ");
    await press([...ed.querySelectorAll("button")].find((b) => b.textContent === "Add item"));
    expect(calls("addPacketTemplateItem")).toEqual([["addPacketTemplateItem", "renewal", "  Photo ID copy "]]);
    // hide
    await press(ed.querySelector('[aria-label="Hide: Fee check"]'));
    expect(calls("updatePacketTemplateItem").at(-1)).toEqual(["updatePacketTemplateItem", "t-renewal-fee_check", { hidden: true }]);
    // move the second item up: only the two items that change number are written
    db.calls = [];
    await press(ed.querySelector('[aria-label="Move up: Proof of 40 hours"]'));
    expect(calls("updatePacketTemplateItem")).toEqual([
      ["updatePacketTemplateItem", "t-renewal-forty_hours_proof", { sort_order: 10 }],
      ["updatePacketTemplateItem", "t-renewal-lic_9214_renewal", { sort_order: 20 }],
    ]);
    // rename: label only
    db.calls = [];
    const nameBox = ed.querySelector('[aria-label="Name of checklist item: Proof of 40 hours"]');
    await act(async () => { nameBox.focus(); });
    await typeInto(nameBox, "Proof of 40 hours (signed)");
    await act(async () => { nameBox.blur(); }); await settle();
    expect(calls("updatePacketTemplateItem")).toEqual([["updatePacketTemplateItem", "t-renewal-forty_hours_proof", { label: "Proof of 40 hours (signed)" }]]);
  });
  it("lists hidden items in the editor only, and offers Show for them", async () => {
    db.template = seeded().map((t) => (t.item_key === "fee_check" && t.kind === "renewal" ? { ...t, hidden: true } : t));
    await mount(<PacketChecklist certificateId="c-alpha" rows={[]} />);
    expect(document.querySelector('[data-testid="packet-renewal"]').textContent).not.toContain("Fee check");
    await press(button("Edit checklist"));
    const ed = document.querySelector('[data-testid="editor-renewal"]');
    expect(ed.querySelector('[aria-label="Show: Fee check"]')).toBeTruthy();
    expect(ed.textContent).toContain("Hidden");
    expect(document.querySelector('[data-testid="packet-template-editor"]').textContent).not.toMatch(/fee_check|lic_508/);
  });
});
