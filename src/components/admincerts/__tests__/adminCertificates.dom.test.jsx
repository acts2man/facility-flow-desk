// @vitest-environment jsdom
// Administrator Certificates screens, mounted for real in jsdom against an IN-MEMORY FIXTURE standing in for the database
// (adminCertificatesData and the auth context are faked; everything else is the real code). Fake names only.
// What this proves: what each screen paints and which writes it asks for. What it cannot prove: row security, the stamp
// trigger, the unique index - those are the database's (Part 1's proofs), not reachable from here.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;
// jsdom lacks these; the Radix primitives call them.
window.HTMLElement.prototype.scrollIntoView = () => {};
window.HTMLElement.prototype.hasPointerCapture = () => false;
window.HTMLElement.prototype.releasePointerCapture = () => {};
globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };

const DAY = 86_400_000;
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
// Pacific calendar date n days from today (same helper the app uses), so colours are stable whenever the test runs.
import { todayLA } from "@/lib/dateLA";
import { PACKET_LISTS, TEMPLATE_KIND_BY_LIST } from "@/lib/adminCertificates";
const pad = (n) => String(n).padStart(2, "0");
const dateIn = (n) => {
  const [y, m, d] = todayLA().split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};

const db = vi.hoisted(() => ({
  role: "executive_director",
  calls: [],
  data: {},
  failHome: null,
}));
const call = (name, ...args) => { db.calls.push([name, ...args]); };

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: db.role }) }));
vi.mock("@/lib/licensingItemsData", () => ({
  listAuthorDirectory: async (ids) => {
    call("listAuthorDirectory", ids);
    return { userById: Object.fromEntries(ids.map((id) => [id, { id, first_name: "Fixture", last_name: "Author", email: "a@example.test" }])), roleRows: [] };
  },
}));
vi.mock("@/lib/adminCertificatesData", () => {
  const rd = (name, key) => async (...args) => { call(name, ...args); return structuredClone(db.data[key] ?? []); };
  return {
    ROW_LIMIT: 500,
    ON_RECORD_CONFLICT: "23505",
    getSopArticle: async () => null,
    ADMIN_CERT_SOP_SLUG: "administrator-certificate-how-to-get-it-and-keep-it",
    listPersons: rd("listPersons", "persons"),
    listCertificates: rd("listCertificates", "certificates"),
    listHomes: rd("listHomes", "homes"),
    listSessions: rd("listSessions", "sessions"),
    listPacketItems: rd("listPacketItems", "packet"),
    // The checklist table, seeded exactly as the migration seeds it (db.data.template is set in beforeEach).
    listPacketTemplate: rd("listPacketTemplate", "template"),
    listFacilities: rd("listFacilities", "facilities"),
    listStaffOptions: rd("listStaffOptions", "staff"),
    listUpdates: async (id) => { call("listUpdates", id); return structuredClone((db.data.updates || []).filter((u) => u.certificate_id === id)); },
    getSettings: async () => { call("getSettings"); return structuredClone(db.data.settings); },
    findLoginsByEmail: async (e) => { call("findLoginsByEmail", e); return structuredClone(db.data.logins || []); },
    listAdministratorsOnRecord: async () => { call("listAdministratorsOnRecord"); return structuredClone(db.data.onRecord || {}); },
    getStaffCertificateSummary: async (id) => { call("getStaffCertificateSummary", id); return structuredClone(db.data.staffSummary?.[id] || { people: [], certs: [], homes: [] }); },
    createPerson: async (f) => { call("createPerson", f); return { id: "new-person", ...f }; },
    updatePerson: async (id, f) => { call("updatePerson", id, f); return { id, ...f }; },
    saveLeadershipNotes: async (id, t) => { call("saveLeadershipNotes", id, t); return {}; },
    createCertificate: async (f) => { call("createCertificate", f); return { id: "new-cert", ...f }; },
    updateCertificate: async (id, f) => { call("updateCertificate", id, f); return {}; },
    addHome: async (f) => { call("addHome", f); return {}; },
    updateHome: async (id, f) => {
      call("updateHome", id, f);
      if (db.failHome) { const e = new Error('duplicate key value violates unique constraint "admin_cert_home_one_on_record_per_facility"'); e.code = "23505"; throw e; }
      return {};
    },
    removeHome: async (id) => { call("removeHome", id); },
    createSession: async (f) => { call("createSession", f); return {}; },
    updateSession: async (id, f) => { call("updateSession", id, f); return {}; },
    savePacketItems: async (id, changes) => { call("savePacketItems", id, changes); return []; },
    addUpdate: async (id, note) => { call("addUpdate", id, note); return {}; },
    saveSettings: async (f) => { call("saveSettings", f); return {}; },
    // Certificate files (their own screen tests are in adminCertFiles.dom.test.jsx); here they only need to exist.
    listCertificateFiles: async (id) => { call("listCertificateFiles", id); return structuredClone((db.data.files || []).filter((f) => f.certificate_id === id)); },
    uploadCertificateObject: async (id, file) => { call("uploadCertificateObject", id, file?.name); return {}; },
    recordCertificateFile: async (p) => { call("recordCertificateFile", p); return {}; },
    openCertificateFile: async (row) => { call("openCertificateFile", row?.id); },
  };
});

import AdministratorCertificates from "@/pages/AdministratorCertificates.jsx";
import StaffAdminCertCard from "@/components/admincerts/StaffAdminCertCard.jsx";
import { AdministratorOnRecordLine, AdministratorOnRecordCell } from "@/components/admincerts/AdministratorOnRecord.jsx";

const fixture = () => ({
  settings: { id: 1, heads_up_days: 180, window_days: 90, due_days: 60, escalate_days: 30, late_fee_amount: 300 },
  facilities: [{ id: "f1", name: "Fixture Home One", home_number: "1" }, { id: "f2", name: "Fixture Home Two", home_number: "2" }],
  persons: [
    { id: "p-alpha", legal_name: "Testperson Alpha", display_name: "Alpha", aka_names: [], dob: "1970-02-03", staff_id: "s1", user_profile_id: "u1", contact_email: null, notes_leadership: "Fixture leadership note", active: true },
    { id: "p-bravo", legal_name: "Testperson Bravo", display_name: null, aka_names: [], dob: "1980-05-06", staff_id: null, user_profile_id: null, contact_email: null, notes_leadership: null, active: true },
    { id: "p-charlie", legal_name: "Testperson Charlie", display_name: "Charlie", aka_names: [], dob: null, staff_id: null, user_profile_id: null, contact_email: null, notes_leadership: null, active: true },
    { id: "p-delta", legal_name: "Testperson Delta", display_name: null, aka_names: [], dob: null, staff_id: null, user_profile_id: null, contact_email: null, notes_leadership: null, active: true },
  ],
  certificates: [
    { id: "c-alpha", person_id: "p-alpha", cert_number: "FIX-1001", stage: "renewal_window", expiration_date: dateIn(45), issued_date: dateIn(-600), exam_fee_paid: true, application_fee_paid: false, created_at: "2026-01-01" },
    { id: "c-bravo", person_id: "p-bravo", cert_number: "FIX-2002", stage: "expired", expiration_date: dateIn(-12), created_at: "2026-01-02" },
    { id: "c-charlie", person_id: "p-charlie", cert_number: null, stage: "active", expiration_date: dateIn(120), created_at: "2026-01-03" },
    // Delta has no certificate yet (an applicant).
  ],
  homes: [{ id: "h1", certificate_id: "c-alpha", facility_id: "f1", role: "Administrator", since_date: "2025-01-01", is_on_record: false }],
  sessions: [
    { id: "s-soon", certificate_id: "c-alpha", kind: "exam_attempt_1", title: "Fixture exam", location: "Fixture City", start_at: iso(NOW + 3 * DAY), status: "booked" },
    { id: "s-far", certificate_id: "c-bravo", kind: "training_class", title: "Fixture far class", location: null, start_at: iso(NOW + 30 * DAY), status: "booked" },
    { id: "s-cancel", certificate_id: "c-bravo", kind: "exam_attempt_2", title: "Fixture cancelled", location: null, start_at: iso(NOW + 2 * DAY), status: "cancelled" },
  ],
  packet: [],
  updates: [
    { id: "u-new", certificate_id: "c-alpha", note: "Fixture newer note", created_by: "author-1", created_at: iso(NOW - DAY) },
    { id: "u-old", certificate_id: "c-alpha", note: "Fixture older note", created_by: "author-1", created_at: iso(NOW - 5 * DAY) },
  ],
  staff: [], logins: [], onRecord: {}, staffSummary: {},
});

let host; let root; let qc;
const text = () => document.body.textContent;
const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
function Sentinel() { const l = useLocation(); return <div data-testid="where">{l.pathname}{l.search}</div>; }

async function mount(ui, path = "/administrator-certificates") {
  host = document.createElement("div");
  document.body.appendChild(host);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <Toaster />
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/administrator-certificates" element={ui} />
            <Route path="*" element={<><Sentinel />{ui}</>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}
const press = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 })); el.click(); }); await settle(); };
const byText = (sel, t) => [...document.body.querySelectorAll(sel)].find((e) => e.textContent.trim() === t || e.textContent.trim().startsWith(t));
const typeInto = async (el, value) => {
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const rowsText = () => [...document.body.querySelectorAll('[data-testid="people-row"]')].map((r) => r.textContent);
const calls = (name) => db.calls.filter((c) => c[0] === name);

// The checklist table as the migration seeds it: same keys, labels and order as PACKET_LISTS.
const seededTemplate = () => Object.entries(PACKET_LISTS).flatMap(([list, def]) => def.items.map((i, n) => ({
  id: `t-${list}-${i.key}`, kind: TEMPLATE_KIND_BY_LIST[list], item_key: i.key, label: i.label, sort_order: (n + 1) * 10, hidden: false,
})));
beforeEach(() => { db.role = "executive_director"; db.calls = []; db.data = { ...fixture(), template: seededTemplate() }; db.failHome = null; });
afterEach(async () => { await act(async () => { root?.unmount(); }); host?.remove(); document.body.innerHTML = ""; });

describe("access: a seat outside the five is sent back and asks the database for nothing", () => {
  for (const role of ["caregiver", "accounting_manager", "placement_agent", "home_admin", "resident_services_coordinator", "it_department", null]) {
    it(`${role ?? "no role"} is redirected to the dashboard with zero requests`, async () => {
      db.role = role;
      await mount(<AdministratorCertificates />);
      expect(document.querySelector('[data-testid="where"]').textContent).toBe("/");
      expect(text()).not.toContain("Testperson");
      expect(db.calls).toEqual([]);
    });
  }
  for (const role of ["executive_director", "app_manager", "home_director", "compliance_manager", "office_manager"]) {
    it(`${role} gets the page`, async () => {
      db.role = role;
      await mount(<AdministratorCertificates />);
      expect(text()).toContain("Administrator Certificates");
      expect(text()).toContain("Testperson Alpha");
    });
  }
});

describe("people list", () => {
  it("one row per person, most urgent first (expired, then soonest, then later, then no certificate)", async () => {
    await mount(<AdministratorCertificates />);
    const rows = rowsText();
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain("Testperson Bravo");
    expect(rows[1]).toContain("Testperson Alpha");
    expect(rows[2]).toContain("Testperson Charlie");
    expect(rows[3]).toContain("Testperson Delta");
  });

  it("shows legal name, everyday name, stage, days left, homes covered and whether there is a CRM login", async () => {
    await mount(<AdministratorCertificates />);
    const alpha = rowsText().find((r) => r.includes("Testperson Alpha"));
    expect(alpha).toContain("Alpha");                 // everyday name
    expect(alpha).toContain("Renewal window");        // stage
    expect(alpha).toContain("45 days left");          // days left
    expect(alpha).toContain("Fixture Home One");      // homes covered
    expect(alpha).toContain("Yes");                   // CRM login linked
    const bravo = rowsText().find((r) => r.includes("Testperson Bravo"));
    expect(bravo).toContain("12 days past");
    expect(bravo).toContain("No");
    expect(rowsText().find((r) => r.includes("Testperson Delta"))).toContain("No certificate yet");
  });

  it("paints the colours from the settings row: orange at 45 days, red + the late-fee badge once expired, gray at 120", async () => {
    await mount(<AdministratorCertificates />);
    const levelOf = (name) => [...document.querySelectorAll('[data-testid="people-row"]')].find((r) => r.textContent.includes(name)).querySelector("[data-level]")?.getAttribute("data-level");
    expect(levelOf("Testperson Alpha")).toBe("due_now");
    expect(levelOf("Testperson Bravo")).toBe("expired");
    expect(levelOf("Testperson Charlie")).toBe("heads_up");
    const bravoRow = [...document.querySelectorAll('[data-testid="people-row"]')].find((r) => r.textContent.includes("Testperson Bravo"));
    expect(bravoRow.querySelector('[data-testid="late-fee-badge"]').textContent).toBe("$300.00 late fee");
    expect(document.querySelectorAll('[data-testid="late-fee-badge"]')).toHaveLength(1);
  });

  it("changing the settings changes the colour with no code change", async () => {
    db.data.settings = { ...db.data.settings, due_days: 30, window_days: 60, late_fee_amount: "125" };
    await mount(<AdministratorCertificates />);
    const alpha = [...document.querySelectorAll('[data-testid="people-row"]')].find((r) => r.textContent.includes("Testperson Alpha"));
    expect(alpha.querySelector("[data-level]").getAttribute("data-level")).toBe("window_open"); // 45 days: past due_days(30), inside window(60)
    expect(document.querySelector('[data-testid="late-fee-badge"]').textContent).toBe("$125.00 late fee");
  });

  it("does not paint a colour before the settings have loaded", async () => {
    db.data.settings = null;
    await mount(<AdministratorCertificates />);
    expect(document.querySelectorAll("[data-level]")).toHaveLength(0);
  });
});

describe("upcoming sessions strip", () => {
  it("lists booked sessions in the next 14 days only, with Pacific time", async () => {
    await mount(<AdministratorCertificates />);
    const strip = document.querySelector('[data-testid="upcoming-strip"]').textContent;
    expect(strip).toContain("Fixture exam");
    expect(strip).toContain("Testperson Alpha");
    expect(strip).toContain("Exam attempt 1");
    expect(strip).toContain(" PT");
    expect(strip).not.toContain("Fixture far class");   // 30 days out
    expect(strip).not.toContain("Fixture cancelled");   // cancelled
  });
  it("says so when nothing is booked", async () => {
    db.data.sessions = [];
    await mount(<AdministratorCertificates />);
    expect(document.querySelector('[data-testid="upcoming-strip"]').textContent).toContain("No classes or exams are booked");
  });
});

describe("a person's detail", () => {
  const open = async (name = "Testperson Alpha") => { await press([...document.querySelectorAll('[data-testid="people-row"]')].find((r) => r.textContent.includes(name))); };

  it("leads with the LEGAL name and shows the check memo line with a working copy button", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await mount(<AdministratorCertificates />);
    await open();
    expect(document.querySelector('[data-testid="person-legal-name"]').textContent).toBe("Testperson Alpha");
    const memo = document.querySelector('[data-testid="check-memo"]');
    expect(memo.textContent).toContain("legal name: Testperson Alpha");
    expect(memo.textContent).toContain("FIX-1001 / DOB 02/03/1970");
    await press(memo.querySelector("button"));
    expect(writeText).toHaveBeenCalledWith("FIX-1001 / DOB 02/03/1970");
  });

  it("each certificate card carries the certificate file section, and the edit form has no file link box", async () => {
    db.data.files = [{ id: "file-1", certificate_id: "c-alpha", storage_path: "c-alpha/1765000000000-fixture.pdf", file_name: "fixture.pdf", mime_type: "application/pdf", size_bytes: 1000, uploaded_by: "author-1", uploaded_at: iso(NOW - DAY), is_current: true, replaced_at: null }];
    await mount(<AdministratorCertificates />);
    await open();
    const card = document.querySelector('[data-testid="certificate-card"]');
    const files = card.querySelector('[data-testid="certificate-files"]');
    expect(files.textContent).toContain("fixture.pdf");
    expect(calls("listCertificateFiles")[0]).toEqual(["listCertificateFiles", "c-alpha"]);
    await press([...files.querySelectorAll("button")].find((b) => b.textContent.trim() === "View certificate"));
    expect(calls("openCertificateFile")).toEqual([["openCertificateFile", "file-1"]]);
    await press([...card.querySelectorAll("button")].find((b) => b.textContent.trim() === "Edit"));
    expect(text()).toContain("Edit certificate");
    expect(text()).not.toContain("Certificate file link");
    await press([...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save"));
    const saved = calls("updateCertificate")[0];
    expect(saved[1]).toBe("c-alpha");
    expect(saved[2]).not.toHaveProperty("certificate_file_url");
  });

  it("says what is missing instead of building a memo from nothing", async () => {
    await mount(<AdministratorCertificates />);
    await open("Testperson Charlie"); // no certificate number, no date of birth
    const memo = document.querySelector('[data-testid="check-memo"]');
    expect(memo.textContent).toContain("certificate number and date of birth");
    expect(memo.querySelector("button")).toBeNull();
  });

  it("leadership notes are shown to this seat and saved on request", async () => {
    await mount(<AdministratorCertificates />);
    await open();
    const box = document.querySelector('[data-testid="leadership-notes"] textarea');
    expect(box.value).toBe("Fixture leadership note");
    await typeInto(box, "Edited fixture note");
    await press(byText('[data-testid="leadership-notes"] button', "Save notes"));
    expect(calls("saveLeadershipNotes")).toEqual([["saveLeadershipNotes", "p-alpha", "Edited fixture note"]]);
  });

  it("packet checklist: two lists, tick + save writes list-prefixed keys, ticking one fee_check leaves the other alone", async () => {
    await mount(<AdministratorCertificates />);
    await open();
    await press(byText('[role="tab"]', "Packet checklist"));
    const newList = document.querySelector('[data-testid="packet-new"]');
    const renewal = document.querySelector('[data-testid="packet-renewal"]');
    expect(newList.textContent).toContain("Copy of congratulatory letter");
    expect(renewal.textContent).toContain("Double hours (if expired)");
    // the grey internal key text is not shown anywhere
    expect(newList.textContent).not.toContain("congratulatory_letter_copy");
    expect(newList.textContent).not.toContain("fee_check");
    expect(renewal.textContent).not.toContain("double_hours_if_expired");
    await press(newList.querySelector('[aria-label="New certificate: Fee check"]'));
    expect(renewal.querySelector('[aria-label="Renewal: Fee check"]').getAttribute("aria-checked")).toBe("false");
    await press(byText('[data-testid="packet-new"] button', "Save checklist"));
    const [, certId, changes] = calls("savePacketItems")[0];
    expect(certId).toBe("c-alpha");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ item_key: "new:fee_check", done: true });
    expect(typeof changes[0].done_at).toBe("string");
  });

  it("updates log: newest first with author and Pacific time, and a new note sends only the certificate and text", async () => {
    await mount(<AdministratorCertificates />);
    await open();
    await press(byText('[role="tab"]', "Updates"));
    const log = document.querySelector('[data-testid="updates-log"]');
    const items = [...log.querySelectorAll("li")].map((li) => li.textContent);
    expect(items[0]).toContain("Fixture newer note");
    expect(items[1]).toContain("Fixture older note");
    expect(items[0]).toContain("Fixture Author");
    expect(items[0]).toContain(" PT");
    await typeInto(log.querySelector("textarea"), "A brand new fixture note");
    await press(byText('[data-testid="updates-log"] button', "Add note"));
    expect(calls("addUpdate")).toEqual([["addUpdate", "c-alpha", "A brand new fixture note"]]);
  });

  it("sessions: a new one is entered in Pacific time and stored as that instant (PST in winter)", async () => {
    await mount(<AdministratorCertificates />);
    await open();
    await press(byText('[role="tab"]', "Sessions"));
    await press(byText("button", "Add session"));
    await typeInto(document.querySelector("#session-title"), "Fixture class");
    await typeInto(document.querySelector("#session-when"), "2026-12-15T09:00");
    await press(byText('[role="dialog"] button', "Save"));
    const [, saved] = calls("createSession")[0];
    expect(saved).toMatchObject({ certificate_id: "c-alpha", kind: "training_class", title: "Fixture class", start_at: "2026-12-15T17:00:00.000Z", status: "booked" });
  });

  it("homes: the on-record toggle writes, and a second 'on record' for the same home is reported in plain words", async () => {
    await mount(<AdministratorCertificates />);
    await open();
    await press(byText('[role="tab"]', "Homes"));
    db.failHome = true;
    await press(document.querySelector('[aria-label="On record for this home"]'));
    expect(calls("updateHome")[0][1]).toBe("h1");
    expect(calls("updateHome")[0][2].is_on_record).toBe(true);
    expect(text()).toContain("already the administrator on record for this home");
  });
});

describe("add person: only the legal name is required", () => {
  it("blocks a blank legal name, then saves a name-only applicant with no staff row and no login", async () => {
    await mount(<AdministratorCertificates />);
    await press(byText("button", "Add person"));
    await press(byText('[role="dialog"] button', "Save"));
    expect(calls("createPerson")).toHaveLength(0);
    expect(text()).toContain("Legal name is required.");
    await typeInto(document.querySelector("#person-legal"), "Testperson Applicant");
    await press(byText('[role="dialog"] button', "Save"));
    const [, saved] = calls("createPerson")[0];
    expect(saved).toMatchObject({ legal_name: "Testperson Applicant", staff_id: null, user_profile_id: null, aka_names: [] });
    expect(calls("createCertificate")).toHaveLength(0);
  });
  it("can add the first certificate in the same step", async () => {
    await mount(<AdministratorCertificates />);
    await press(byText("button", "Add person"));
    await typeInto(document.querySelector("#person-legal"), "Testperson Applicant");
    await press(document.querySelector('[aria-label="Add a certificate now"]'));
    await typeInto(document.querySelector("#cert-number"), "FIX-9999");
    await press(byText('[role="dialog"] button', "Save"));
    expect(calls("createCertificate")[0][1]).toMatchObject({ person_id: "new-person", cert_number: "FIX-9999", stage: "not_started" });
  });
});

describe("sop and settings", () => {
  it("SOP is a heading and an empty placeholder, read-only", async () => {
    await mount(<AdministratorCertificates />);
    await press(byText('[role="tab"]', "SOP"));
    const sop = document.querySelector('[data-testid="sop-tab"]');
    expect(sop.querySelector("h2").textContent).toBe("Standard operating procedure");
    expect(sop.querySelectorAll("p")).toHaveLength(1);
    expect(sop.textContent).toBe("Standard operating procedureNothing has been added here yet.");
    expect(sop.querySelectorAll("input, textarea, button")).toHaveLength(0);
  });
  it("settings: an out-of-order set of numbers is refused; a good set is saved as numbers", async () => {
    await mount(<AdministratorCertificates />);
    await press(byText('[role="tab"]', "Settings"));
    expect(document.querySelector("#set-heads_up_days").value).toBe("180");
    await typeInto(document.querySelector("#set-heads_up_days"), "50");
    await press(byText('[data-testid="settings-tab"] button', "Save settings"));
    expect(calls("saveSettings")).toHaveLength(0);
    expect(text()).toContain("The window must not be longer than the heads-up.");
    await typeInto(document.querySelector("#set-heads_up_days"), "200");
    await typeInto(document.querySelector("#set-late_fee_amount"), "350");
    await press(byText('[data-testid="settings-tab"] button', "Save settings"));
    expect(calls("saveSettings")[0][1]).toEqual({ heads_up_days: "200", window_days: "90", due_days: "60", escalate_days: "30", late_fee_amount: "350" });
  });
});

describe("staff page card (read-only)", () => {
  const summary = () => ({
    people: [{ id: "p-alpha", legal_name: "Testperson Alpha" }],
    certs: [{ id: "c-alpha", person_id: "p-alpha", stage: "renewal_window", expiration_date: dateIn(45) }],
    homes: [{ certificate_id: "c-alpha", facility_id: "f1", is_on_record: true }],
  });
  it("shows stage, expiration, homes and a link for one of the five seats, with no form controls", async () => {
    db.data.staffSummary = { s1: summary() };
    await mount(<StaffAdminCertCard staffId="s1" />, "/staff/s1");
    const card = document.querySelector('[data-testid="staff-admin-cert-card"]');
    expect(card.textContent).toContain("Renewal window");
    expect(card.textContent).toContain("Fixture Home One");
    expect(card.textContent).toContain("Due now");
    expect(card.querySelector("a").getAttribute("href")).toBe("/administrator-certificates?person=p-alpha");
    expect(card.querySelectorAll("input, textarea, select, [role=checkbox], [role=switch]")).toHaveLength(0);
  });
  it("shows nothing when no certificate person is linked to that staff row", async () => {
    await mount(<StaffAdminCertCard staffId="s-none" />, "/staff/s-none");
    expect(document.querySelector('[data-testid="staff-admin-cert-card"]')).toBeNull();
  });
  for (const role of ["caregiver", "home_admin", "accounting_manager", "placement_agent", "resident_services_coordinator"]) {
    it(`shows nothing, and asks for nothing, for ${role}`, async () => {
      db.role = role;
      db.data.staffSummary = { s1: summary() };
      await mount(<StaffAdminCertCard staffId="s1" />, "/staff/s1");
      expect(document.querySelector('[data-testid="staff-admin-cert-card"]')).toBeNull();
      expect(db.calls).toEqual([]);
    });
  }
});

describe("facility pages: Administrator on record (read-only)", () => {
  it("is blank ('—') for a home with nobody on record, and shows the legal name when there is one", async () => {
    await mount(<><AdministratorOnRecordLine facilityId="f1" /><AdministratorOnRecordLine facilityId="f2" /></>, "/facilities/f1");
    let lines = [...document.querySelectorAll('[data-testid="admin-on-record-line"]')].map((l) => l.textContent);
    expect(lines).toEqual(["Administrator on record:—", "Administrator on record:—"]);
  });
  it("names the person on record by LEGAL name", async () => {
    db.data.onRecord = { f1: { legal_name: "Testperson Alpha", display_name: "Alpha" } };
    await mount(<><AdministratorOnRecordLine facilityId="f1" /><span data-testid="cell"><AdministratorOnRecordCell facilityId="f1" /></span></>, "/facilities/f1");
    expect(document.querySelector('[data-testid="admin-on-record-line"]').textContent).toContain("Testperson Alpha (Alpha)");
    expect(document.querySelector('[data-testid="cell"]').textContent).toBe("Testperson Alpha (Alpha)");
  });
  it("renders nothing and makes no request for a seat outside the five", async () => {
    db.role = "placement_agent";
    db.data.onRecord = { f1: { legal_name: "Testperson Alpha", display_name: null } };
    await mount(<AdministratorOnRecordLine facilityId="f1" />, "/facilities/f1");
    expect(document.querySelector('[data-testid="admin-on-record-line"]')).toBeNull();
    expect(db.calls).toEqual([]);
  });
});
