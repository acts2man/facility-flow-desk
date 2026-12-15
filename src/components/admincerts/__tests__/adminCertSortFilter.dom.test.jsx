// @vitest-environment jsdom
// Administrator Certificates: the "Show inactive" switch, the sortable / filterable headers, the "N of M" line and the
// phone layout, on the REAL page mounted in jsdom against an in-memory fixture (the data layer and auth context are
// faked; everything else is the real code). Fake names only.
// What this cannot prove: real layout. jsdom has no layout engine, so "the header stays at the top while scrolling" and
// "nothing is cut off at 390px" are checked in a real browser (see the pull request), not here. The phone layout is
// switched on below by faking the measured width.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { todayLA } from "@/lib/dateLA";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;
window.HTMLElement.prototype.scrollIntoView = () => {};
window.HTMLElement.prototype.hasPointerCapture = () => false;
window.HTMLElement.prototype.releasePointerCapture = () => {};
globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };

const pad = (n) => String(n).padStart(2, "0");
const dateIn = (n) => {
  const [y, m, d] = todayLA().split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};

const db = vi.hoisted(() => ({ data: {}, calls: [] }));

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: "executive_director" }) }));
vi.mock("@/lib/licensingItemsData", () => ({ listAuthorDirectory: async () => ({ userById: {}, roleRows: [] }) }));
vi.mock("@/lib/adminCertificatesData", () => {
  const rd = (key) => async () => structuredClone(db.data[key] ?? []);
  const write = (name) => async (...args) => { db.calls.push([name, ...args]); return {}; };
  return {
    ROW_LIMIT: 500,
    ON_RECORD_CONFLICT: "23505",
    listPersons: rd("persons"), listCertificates: rd("certificates"), listHomes: rd("homes"), listSessions: rd("sessions"),
    listPacketItems: rd("packet"), listFacilities: rd("facilities"), listStaffOptions: rd("staff"),
    listUpdates: async () => [], getSettings: async () => structuredClone(db.data.settings),
    findLoginsByEmail: async () => [], listLinkedProfileIds: async () => [], listAdministratorsOnRecord: async () => ({}),
    getStaffCertificateSummary: async () => ({ people: [], certs: [], homes: [] }),
    createPerson: write("createPerson"), updatePerson: write("updatePerson"), saveLeadershipNotes: write("saveLeadershipNotes"),
    createCertificate: write("createCertificate"), updateCertificate: write("updateCertificate"),
    addHome: write("addHome"), updateHome: write("updateHome"), removeHome: write("removeHome"),
    createSession: write("createSession"), updateSession: write("updateSession"),
    savePacketItems: async () => [], addUpdate: write("addUpdate"), saveSettings: write("saveSettings"),
  };
});

import AdministratorCertificates from "@/pages/AdministratorCertificates.jsx";

const person = (id, legal, extra = {}) => ({ id, legal_name: legal, display_name: null, aka_names: [], dob: null, staff_id: null, user_profile_id: null, contact_email: null, notes_leadership: null, active: true, ...extra });
// Six people, four certificates: two people have NO certificate row (one active, one inactive), as on the live list.
const fixture = () => ({
  settings: { id: 1, heads_up_days: 180, window_days: 90, due_days: 60, escalate_days: 30, late_fee_amount: 300 },
  facilities: [{ id: "f1", name: "Fixture Oak House", home_number: "1" }, { id: "f2", name: "Fixture Elm House", home_number: "2" }],
  persons: [
    person("p-alpha", "Testperson Alpha", { display_name: "Al", user_profile_id: "u1" }),
    person("p-bravo", "Testperson Bravo"),
    person("p-charlie", "Testperson Charlie", { display_name: "Chaz" }),
    person("p-delta", "Testperson Delta"),
    person("p-nocert", "Testperson Nocert"),
    person("p-former", "Testperson Former", { active: false }),
  ],
  certificates: [
    { id: "c-alpha", person_id: "p-alpha", cert_number: "FIX-1", stage: "renewal_window", expiration_date: dateIn(45), created_at: "2026-01-01" },
    { id: "c-bravo", person_id: "p-bravo", cert_number: "FIX-2", stage: "expired", expiration_date: dateIn(-12), created_at: "2026-01-02" },
    { id: "c-charlie", person_id: "p-charlie", cert_number: "FIX-3", stage: "active", expiration_date: dateIn(120), created_at: "2026-01-03" },
    { id: "c-delta", person_id: "p-delta", cert_number: null, stage: "training", expiration_date: null, created_at: "2026-01-04" },
  ],
  homes: [
    { id: "h1", certificate_id: "c-alpha", facility_id: "f1", role: "Administrator", since_date: null, is_on_record: false },
    { id: "h2", certificate_id: "c-bravo", facility_id: "f2", role: "Administrator", since_date: null, is_on_record: false },
  ],
  sessions: [
    { id: "s1", certificate_id: "c-delta", kind: "training_class", title: "Fixture class", location: "Fixture City", start_at: "2026-12-20T16:00:00Z", status: "booked" },
    { id: "s2", certificate_id: "c-alpha", kind: "exam_attempt_1", title: null, location: null, start_at: "2027-01-21T16:30:00Z", status: "booked" },
    { id: "s3", certificate_id: "c-bravo", kind: "exam_attempt_2", title: "Fixture retake", location: null, start_at: "2027-02-01T21:30:00Z", status: "cancelled" },
  ],
  packet: [], staff: [],
});

let host; let root;
const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <Toaster />
        <MemoryRouter initialEntries={["/administrator-certificates"]}>
          <Routes><Route path="*" element={<AdministratorCertificates />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}
const q = (sel) => document.body.querySelector(sel);
const qa = (sel) => [...document.body.querySelectorAll(sel)];
const tid = (id) => q(`[data-testid="${id}"]`);
const press = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 })); el.click(); }); await settle(); };
const type = async (el, value) => {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
  await settle();
};
const choose = async (el, value) => {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
};
const KNOWN = ["Alpha", "Bravo", "Charlie", "Delta", "Nocert", "Former"].map((n) => `Testperson ${n}`);
// Which person each row is, top to bottom (textContent runs the cells together, so match on the known names).
const names = () => qa('[data-testid="people-row"]').map((r) => KNOWN.find((n) => r.textContent.includes(n)));
const rowOf = (name) => qa('[data-testid="people-row"]').find((r) => r.textContent.includes(name));
const count = (id = "people-count") => tid(id).textContent;
const tab = (label) => qa('[role="tab"]').find((t) => t.textContent.trim() === label);
const sessionWhens = () => qa('[data-testid="session-when"]').map((e) => e.textContent);
const showInactive = () => q('[aria-label="Show inactive people"]');

// The order with nothing clicked: most urgent first, then people with no date by legal name.
const DEFAULT_ORDER = ["Testperson Bravo", "Testperson Alpha", "Testperson Charlie", "Testperson Delta", "Testperson Nocert"];

const realRect = Element.prototype.getBoundingClientRect;
const fakeWidth = (width) => { Element.prototype.getBoundingClientRect = () => ({ width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON() {} }); };

beforeEach(() => { db.data = fixture(); db.calls = []; });
afterEach(async () => {
  Element.prototype.getBoundingClientRect = realRect;
  await act(async () => { root?.unmount(); });
  host?.remove();
  document.body.innerHTML = "";
});

describe("Show inactive, and people who have no certificate", () => {
  it("OFF: every active person has a row, including the one with no certificate; the inactive person is hidden and counted", async () => {
    await mount();
    expect(showInactive().getAttribute("aria-checked")).toBe("false");
    expect(names()).toEqual(DEFAULT_ORDER);
    expect(rowOf("Testperson Nocert").textContent).toContain("No certificate yet");
    expect(rowOf("Testperson Former")).toBeUndefined();
    expect(count()).toBe("5 of 6 people");
    expect(tid("people-count-note").textContent).toBe("1 inactive hidden");
  });

  it("ON: the inactive person (who has no certificate either) appears, marked Inactive, and the count says so", async () => {
    await mount();
    await press(showInactive());
    expect(showInactive().getAttribute("aria-checked")).toBe("true");
    expect(names()).toHaveLength(6);
    const former = rowOf("Testperson Former");
    expect(former.textContent).toContain("Inactive");
    expect(former.textContent).toContain("No certificate yet");
    expect(former.querySelector('[data-testid="inactive-badge"]')).not.toBeNull();
    expect(qa('[data-testid="inactive-badge"]')).toHaveLength(1);
    expect(count()).toBe("6 of 6 people");
    expect(tid("people-count-note")).toBeNull();
    await press(showInactive());
    expect(names()).toEqual(DEFAULT_ORDER);
    expect(count()).toBe("5 of 6 people");
  });
});

describe("People: every header sorts", () => {
  it("click = ascending, again = descending, again = the default urgency order, with an arrow on the active column", async () => {
    await mount();
    const header = () => tid("sort-legalName");
    expect(header().closest("th").getAttribute("aria-sort")).toBe("none");
    await press(header());
    expect(names()).toEqual(["Testperson Alpha", "Testperson Bravo", "Testperson Charlie", "Testperson Delta", "Testperson Nocert"]);
    expect(header().closest("th").getAttribute("aria-sort")).toBe("ascending");
    expect(header().querySelector('[data-sort-arrow="asc"]')).not.toBeNull();
    await press(header());
    expect(names()).toEqual(["Testperson Nocert", "Testperson Delta", "Testperson Charlie", "Testperson Bravo", "Testperson Alpha"]);
    expect(header().closest("th").getAttribute("aria-sort")).toBe("descending");
    expect(header().querySelector('[data-sort-arrow="desc"]')).not.toBeNull();
    await press(header());
    expect(names()).toEqual(DEFAULT_ORDER);
    expect(header().closest("th").getAttribute("aria-sort")).toBe("none");
    expect(q("[data-sort-arrow]")).toBeNull();
  });

  it("all seven columns have a sort header, and only one column shows an arrow at a time", async () => {
    await mount();
    const ids = ["legalName", "everydayName", "stage", "expires", "daysLeft", "homes", "login"];
    for (const id of ids) expect(tid(`sort-${id}`)).not.toBeNull();
    expect(qa('[data-testid="people-scroll"] thead tr:first-child th')).toHaveLength(7);
    await press(tid("sort-stage"));
    await press(tid("sort-homes"));
    expect(qa("[data-sort-arrow]")).toHaveLength(1);
    expect(tid("sort-homes").closest("th").getAttribute("aria-sort")).toBe("ascending");
    expect(tid("sort-stage").closest("th").getAttribute("aria-sort")).toBe("none");
  });

  it("days left and expires sort as numbers, and people with no date are last in both directions", async () => {
    await mount();
    await press(tid("sort-daysLeft"));
    expect(names()).toEqual(["Testperson Bravo", "Testperson Alpha", "Testperson Charlie", "Testperson Delta", "Testperson Nocert"]); // -12, 45, 120
    await press(tid("sort-daysLeft"));
    expect(names()).toEqual(["Testperson Charlie", "Testperson Alpha", "Testperson Bravo", "Testperson Delta", "Testperson Nocert"]); // 120, 45, -12
    await press(tid("sort-expires"));
    expect(names().slice(-2)).toEqual(["Testperson Delta", "Testperson Nocert"]);
    await press(tid("sort-expires"));
    expect(names().slice(-2)).toEqual(["Testperson Delta", "Testperson Nocert"]);
    expect(names()[0]).toBe("Testperson Charlie");
  });
});

describe("People: every column filters, with a count and Clear filters", () => {
  it("has a filter under every header: text, dropdown, from / to and min / max", async () => {
    await mount();
    const row = tid("people-filter-row");
    expect(row.querySelectorAll("th")).toHaveLength(7);
    expect(tid("filter-legalName").type).toBe("search");
    expect(tid("filter-everydayName").type).toBe("search");
    expect(tid("filter-homes").type).toBe("search");
    expect(tid("filter-stage").tagName).toBe("SELECT");
    expect([...tid("filter-login").options].map((o) => o.textContent)).toEqual(["All", "Yes", "No"]);
    expect(tid("filter-expires-low").type).toBe("date");
    expect(tid("filter-expires-high").type).toBe("date");
    expect(tid("filter-daysLeft-low").getAttribute("aria-label")).toBe("Days left min");
    expect(tid("filter-daysLeft-high").getAttribute("aria-label")).toBe("Days left max");
  });

  it("each filter narrows the rows and the count; Clear filters puts everyone back and leaves Show inactive alone", async () => {
    await mount();
    expect(tid("people-count-clear")).toBeNull();
    await type(tid("filter-legalName"), "bRAVO");
    expect(names()).toEqual(["Testperson Bravo"]);
    expect(count()).toBe("1 of 6 people");
    await press(tid("people-count-clear"));
    expect(names()).toEqual(DEFAULT_ORDER);
    expect(tid("filter-legalName").value).toBe("");

    await type(tid("filter-everydayName"), "cha");
    expect(names()).toEqual(["Testperson Charlie"]);
    await press(tid("people-count-clear"));

    await choose(tid("filter-stage"), "none");
    expect(names()).toEqual(["Testperson Nocert"]);
    await press(showInactive());
    expect(names()).toEqual(["Testperson Former", "Testperson Nocert"]);
    expect(count()).toBe("2 of 6 people");
    await press(tid("people-count-clear"));
    expect(showInactive().getAttribute("aria-checked")).toBe("true");
    expect(count()).toBe("6 of 6 people");
    await press(showInactive());

    await choose(tid("filter-login"), "yes");
    expect(names()).toEqual(["Testperson Alpha"]);
    await choose(tid("filter-login"), "no");
    expect(names()).toEqual(["Testperson Bravo", "Testperson Charlie", "Testperson Delta", "Testperson Nocert"]);
    await press(tid("people-count-clear"));

    await type(tid("filter-homes"), "elm");
    expect(names()).toEqual(["Testperson Bravo"]);
    await press(tid("people-count-clear"));

    await type(tid("filter-daysLeft-low"), "0");
    expect(names()).toEqual(["Testperson Alpha", "Testperson Charlie"]);
    await type(tid("filter-daysLeft-high"), "45");
    expect(names()).toEqual(["Testperson Alpha"]);
    expect(count()).toBe("1 of 6 people");
    await press(tid("people-count-clear"));

    await type(tid("filter-expires-low"), dateIn(-12));
    await type(tid("filter-expires-high"), dateIn(45));
    expect(names()).toEqual(["Testperson Bravo", "Testperson Alpha"]);
    await type(tid("filter-expires-low"), dateIn(-11));
    expect(names()).toEqual(["Testperson Alpha"]);
  });

  it("says so when nothing matches", async () => {
    await mount();
    await type(tid("filter-legalName"), "nobody-by-this-name");
    expect(names()).toEqual([]);
    expect(count()).toBe("0 of 6 people");
    expect(document.body.textContent).toContain("No one matches these filters.");
  });

  it("the sort, the filters and the switch are still set after opening a person and coming back", async () => {
    await mount();
    await press(showInactive());
    await choose(tid("filter-login"), "no");
    await press(tid("sort-legalName"));
    await press(tid("sort-legalName"));
    const before = names();
    expect(before).toEqual(["Testperson Nocert", "Testperson Former", "Testperson Delta", "Testperson Charlie", "Testperson Bravo"]);
    await press(rowOf("Testperson Delta"));
    expect(names()).toEqual([]);
    await press(qa("button").find((b) => b.textContent.includes("All people") || b.textContent.includes("Back")));
    expect(names()).toEqual(before);
    expect(showInactive().getAttribute("aria-checked")).toBe("true");
    expect(tid("filter-login").value).toBe("no");
  });
});

describe("Sessions tab: the same sort and filter headers", () => {
  const NEWEST_FIRST = ["Mon, Feb 1, 2027, 1:30 PM PT", "Thu, Jan 21, 2027, 8:30 AM PT", "Sun, Dec 20, 2026, 8:00 AM PT"];

  it("shows every session newest first with the full Pacific date and time, and a count", async () => {
    await mount();
    await press(tab("Sessions"));
    expect(sessionWhens()).toEqual(NEWEST_FIRST);
    expect(count("sessions-count")).toBe("3 of 3 sessions");
    for (const id of ["date", "kind", "person", "title", "status"]) expect(tid(`sort-${id}`)).not.toBeNull();
    expect(tid("sessions-filter-row")).not.toBeNull();
  });

  it("date header: ascending, descending, default", async () => {
    await mount();
    await press(tab("Sessions"));
    await press(tid("sort-date"));
    expect(sessionWhens()).toEqual([...NEWEST_FIRST].reverse());
    expect(tid("sort-date").closest("th").getAttribute("aria-sort")).toBe("ascending");
    await press(tid("sort-date"));
    expect(sessionWhens()).toEqual(NEWEST_FIRST);
    expect(tid("sort-date").closest("th").getAttribute("aria-sort")).toBe("descending");
    await press(tid("sort-date"));
    expect(tid("sort-date").closest("th").getAttribute("aria-sort")).toBe("none");
  });

  it("filters by kind, person, title / location, date and status; Clear filters restores all", async () => {
    await mount();
    await press(tab("Sessions"));
    await choose(tid("filter-kind"), "training_class");
    expect(sessionWhens()).toEqual(["Sun, Dec 20, 2026, 8:00 AM PT"]);
    expect(count("sessions-count")).toBe("1 of 3 sessions");
    await press(tid("sessions-count-clear"));
    await type(tid("filter-person"), "alpha");
    expect(sessionWhens()).toEqual(["Thu, Jan 21, 2027, 8:30 AM PT"]);
    await press(tid("sessions-count-clear"));
    await type(tid("filter-title"), "city");
    expect(sessionWhens()).toEqual(["Sun, Dec 20, 2026, 8:00 AM PT"]);
    await press(tid("sessions-count-clear"));
    await choose(tid("filter-status"), "cancelled");
    expect(sessionWhens()).toEqual(["Mon, Feb 1, 2027, 1:30 PM PT"]);
    await press(tid("sessions-count-clear"));
    await type(tid("filter-date-low"), "2027-01-21");
    await type(tid("filter-date-high"), "2027-01-31");
    expect(sessionWhens()).toEqual(["Thu, Jan 21, 2027, 8:30 AM PT"]);
    await press(tid("sessions-count-clear"));
    expect(sessionWhens()).toEqual(NEWEST_FIRST);
  });

  it("the session filters are still set after switching to People and back", async () => {
    await mount();
    await press(tab("Sessions"));
    await choose(tid("filter-status"), "booked");
    await press(tab("People"));
    await press(tab("Sessions"));
    expect(tid("filter-status").value).toBe("booked");
    expect(count("sessions-count")).toBe("2 of 3 sessions");
  });

  it("a person's own session list has no sort or filter headers (few rows), and still lists the session", async () => {
    await mount();
    await press(rowOf("Testperson Delta"));
    await press(tab("Sessions"));
    expect(sessionWhens()).toEqual(["Sun, Dec 20, 2026, 8:00 AM PT"]);
    expect(tid("sessions-filter-row")).toBeNull();
    expect(tid("sessions-count")).toBeNull();
    expect(q('[data-testid^="sort-"]')).toBeNull();
  });
});

describe("in-between width (tablet, small laptop): still a table, with the filters behind a Filters button", () => {
  beforeEach(() => fakeWidth(800));

  it("People: table with sortable headers and no filter row; the Filters button filters it", async () => {
    await mount();
    expect(tid("people-scroll").querySelector("table")).not.toBeNull();
    expect(tid("people-filter-row")).toBeNull();
    expect(tid("sort-strip")).toBeNull();
    await press(tid("sort-legalName"));
    expect(names()[0]).toBe("Testperson Alpha");
    expect(tid("sort-legalName").closest("th").getAttribute("aria-sort")).toBe("ascending");
    await press(tid("filters-button"));
    await choose(tid("filter-login"), "yes");
    await press(tid("filters-sheet-done"));
    expect(names()).toEqual(["Testperson Alpha"]);
    expect(count()).toBe("1 of 6 people");
    expect(tid("filters-button").textContent.trim()).toBe("Filters (1)");
  });

  it("Sessions: table with the full date, no filter row, a Filters button", async () => {
    await mount();
    await press(tab("Sessions"));
    expect(tid("sessions-scroll").querySelector("table")).not.toBeNull();
    expect(tid("sessions-filter-row")).toBeNull();
    expect(sessionWhens()[0]).toBe("Mon, Feb 1, 2027, 1:30 PM PT");
    await press(tid("filters-button"));
    await choose(tid("filter-status"), "cancelled");
    await press(tid("filters-sheet-done"));
    expect(count("sessions-count")).toBe("1 of 3 sessions");
  });
});

describe("phone width: cards, a Filters button and a sort strip (no table, nothing to scroll sideways)", () => {
  beforeEach(() => fakeWidth(358)); // a 390px phone minus the page padding

  it("People: one card per person with all seven values, no table", async () => {
    await mount();
    expect(q("table")).toBeNull();
    expect(names()).toEqual(DEFAULT_ORDER);
    const card = rowOf("Testperson Alpha").textContent;
    for (const label of ["Everyday name", "Stage", "Expires", "Days left", "Homes covered", "CRM login"]) expect(card).toContain(label);
    expect(card).toContain("Al");
    expect(card).toContain("Renewal window");
    expect(card).toContain("45 days left");
    expect(card).toContain("Fixture Oak House");
    expect(card).toContain("Yes");
    expect(rowOf("Testperson Nocert").textContent).toContain("No certificate yet");
    expect(count()).toBe("5 of 6 people");
  });

  it("People: Show inactive still works, and tapping a card opens the person", async () => {
    await mount();
    await press(showInactive());
    expect(rowOf("Testperson Former").textContent).toContain("Inactive");
    expect(count()).toBe("6 of 6 people");
    await press(rowOf("Testperson Bravo"));
    expect(document.body.textContent).toContain("FIX-2");
  });

  it("People: the column headers are a sort strip with the same three steps", async () => {
    await mount();
    expect(tid("sort-strip").querySelectorAll("button")).toHaveLength(7);
    await press(tid("sort-legalName"));
    expect(names()[0]).toBe("Testperson Alpha");
    expect(tid("sort-legalName").getAttribute("aria-pressed")).toBe("true");
    expect(tid("sort-legalName").querySelector('[data-sort-arrow="asc"]')).not.toBeNull();
    await press(tid("sort-legalName"));
    expect(names()[0]).toBe("Testperson Nocert");
    await press(tid("sort-legalName"));
    expect(names()).toEqual(DEFAULT_ORDER);
    expect(tid("sort-legalName").getAttribute("aria-pressed")).toBe("false");
  });

  it("People: the Filters button opens all seven filters, shows how many are in use, and Clear filters works", async () => {
    await mount();
    expect(tid("filters-sheet")).toBeNull();
    expect(tid("filters-button").textContent.trim()).toBe("Filters");
    await press(tid("filters-button"));
    const sheet = tid("filters-sheet");
    for (const id of ["filter-legalName", "filter-everydayName", "filter-stage", "filter-expires-low", "filter-expires-high", "filter-daysLeft-low", "filter-daysLeft-high", "filter-homes", "filter-login"]) {
      expect(sheet.querySelector(`[data-testid="${id}"]`)).not.toBeNull();
    }
    await choose(tid("filter-stage"), "expired");
    expect(tid("filters-sheet-count").textContent).toBe("1 person matches");
    await press(tid("filters-sheet-done"));
    expect(names()).toEqual(["Testperson Bravo"]);
    expect(count()).toBe("1 of 6 people");
    expect(tid("filters-button").textContent.trim()).toBe("Filters (1)");
    await press(tid("people-count-clear"));
    expect(names()).toEqual(DEFAULT_ORDER);
    expect(tid("filters-button").textContent.trim()).toBe("Filters");
  });

  it("Sessions: one card per session with the WHOLE date and time, no table, and the same sort and filters", async () => {
    await mount();
    await press(tab("Sessions"));
    expect(q("table")).toBeNull();
    expect(sessionWhens()).toEqual(["Mon, Feb 1, 2027, 1:30 PM PT", "Thu, Jan 21, 2027, 8:30 AM PT", "Sun, Dec 20, 2026, 8:00 AM PT"]);
    // The date line may wrap; it must not be forced onto one line or clipped.
    for (const el of qa('[data-testid="session-when"]')) {
      expect(el.className).not.toMatch(/whitespace-nowrap|truncate|overflow-hidden/);
    }
    const first = qa('[data-testid="session-row"]')[2].textContent;
    expect(first).toContain("Training class");
    expect(first).toContain("Testperson Delta");
    expect(first).toContain("Fixture class · Fixture City");
    expect(first).toContain("Booked");
    await press(tid("sort-date"));
    expect(sessionWhens()[0]).toBe("Sun, Dec 20, 2026, 8:00 AM PT");
    await press(tid("filters-button"));
    await choose(tid("filter-kind"), "exam_attempt_1");
    await press(tid("filters-sheet-done"));
    expect(sessionWhens()).toEqual(["Thu, Jan 21, 2027, 8:30 AM PT"]);
    expect(count("sessions-count")).toBe("1 of 3 sessions");
  });

  it("Sessions: Mark done on a card still writes", async () => {
    await mount();
    await press(tab("Sessions"));
    const card = qa('[data-testid="session-row"]')[1];
    await press([...card.querySelectorAll("button")].find((b) => b.textContent === "Mark done"));
    expect(db.calls).toEqual([["updateSession", "s2", { status: "done" }]]);
  });
});
