// @vitest-environment jsdom
// Care-home Meals, Staff Association, Appointments, Maintenance and Daily Operations (2026-12-15): none of them reads
// the retired ComplianceTask table any more; each reads the live table that holds its data.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const calls = vi.hoisted(() => ({ transport: [], task: [], docs: [], incidents: [] }));
const role = vi.hoisted(() => ({ value: "executive_director" }));

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/lib/dateLA", () => ({ todayLA: () => "2026-12-15", laDateOf: (t) => String(t).slice(0, 10) }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: role.value }) }));
vi.mock("@/components/carehome/operations/MaintenanceLogTab", () => ({ default: ({ facilityId }) => <div>MAINT LOG {facilityId}</div> }));
vi.mock("@/lib/facilityDocumentsData", async (orig) => {
  const real = await orig();
  return {
    ...real,
    listFacilityDocuments: async (facilityId, opts) => {
      calls.docs.push([facilityId, opts]);
      return [
        { id: "d1", document_type: "meal_plan", title: "Winter menu", file_name: "menu.pdf", uploaded_at: "2026-12-01" },
        { id: "d2", document_type: "staff_association", title: "Association form", file_name: "sa.pdf", uploaded_at: "2026-12-01" },
        { id: "d3", document_type: "inspection_report", title: "Inspection", file_name: "i.pdf", uploaded_at: "2026-12-01" },
      ];
    },
  };
});
vi.mock("@/lib/repairTaskIds", () => ({ repairTaskIdSet: async () => new Set(["t1"]) }));
vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: {
      ResidentTransportation: { filter: async (q) => { calls.transport.push(q); return [
        { id: "a1", resident_id: "r1", appointment_date: "2026-12-20", appointment_time: "10:00", purpose: "Dentist", status: "scheduled" },
        { id: "a2", resident_id: "r1", appointment_date: "2026-12-10", purpose: "Eye doctor", status: "scheduled" },
        { id: "a3", resident_id: "r2", appointment_date: "2026-12-15", purpose: "Lab work", status: "scheduled" },
        { id: "a4", resident_id: "r2", appointment_date: "2026-12-01", purpose: "Old", status: "completed" },
      ]; } },
      Task: { filter: async (q) => { calls.task.push(q); return [
        { id: "t1", title: "Fix gate", task_type: "walkthrough_item", status: "pending", due_date: "2026-12-15" },
        { id: "t2", title: "Order gloves", task_type: "task", status: "pending", due_date: "2026-12-15" },
        { id: "t3", title: "Later", task_type: "task", status: "pending", due_date: "2026-12-20" },
        { id: "t4", title: "Resident file: LIC 602 (Out of date)", task_type: "walkthrough_item", status: "pending", due_date: "2026-12-16" },
      ]; }, update: async () => ({}) },
      IncidentReport: { filter: async (q) => { calls.incidents.push(q); return [{ id: "i1", incident_type: "Fall", description: "x", reported_at: "2026-12-15T09:00:00Z" }]; } },
    },
  },
}));

import MealsTab from "@/components/carehome/MealsTab";
import StaffAssociationTab from "@/components/carehome/StaffAssociationTab";
import AppointmentsTab from "@/components/carehome/AppointmentsTab";
import MaintenanceTab from "@/components/carehome/MaintenanceTab";
import DailyOpsTab from "@/components/carehome/DailyOpsTab";
import { residentsInHome } from "@/lib/careHomeAppointments";

let root, host;
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function mount(el) {
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter>{el}</MemoryRouter></QueryClientProvider>); });
  await wait(80);
}
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  if (host) host.remove(); root = host = null;
  for (const k of Object.keys(calls)) calls[k].length = 0;
  role.value = "executive_director";
});
const HOME = { id: "ch1", facility_id: "fac-16" };
const RES = [{ id: "r1", first_name: "Ann", last_name: "Lee" }, { id: "r2", first_name: "Bo", last_name: "Kim" }];
const text = () => document.body.textContent;
const hasButton = (t) => [...document.querySelectorAll("button")].some((b) => b.textContent.trim().startsWith(t));

describe("legacy care-home tabs read live data", () => {
  it("no tab reads ComplianceTask or care_home_id tasks any more", () => {
    for (const f of ["MealsTab", "StaffAssociationTab", "AppointmentsTab", "MaintenanceTab", "DailyOpsTab"]) {
      expect(fs.readFileSync(`src/components/carehome/${f}.jsx`, "utf8")).not.toMatch(/entities\.ComplianceTask|Activity\.filter|CareHomeFile\./);
    }
  });

  it("the migration only widens the document type list, and the screen list matches it", async () => {
    const mig = fs.readFileSync("supabase/migrations/20261215073200_facility_document_meal_staff_types.sql", "utf8");
    // The newest migration that redefines the type list (the Taxes tab added three types) is what the screen list must equal.
    const newest = fs.readFileSync("supabase/migrations/20261218052200_llc_annual_fee_tasks_and_taxes_tab.sql", "utf8");
    const { DOCUMENT_TYPES } = await import("@/lib/facilityDocumentsData");
    const from = newest.indexOf("add constraint facility_document_document_type_check");
    const sqlTypes = [...newest.slice(from, newest.indexOf("]::text[]", from)).matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
    expect(new Set(sqlTypes)).toEqual(new Set(DOCUMENT_TYPES));
    for (const t of ["meal_plan", "diet_order", "staff_association"]) expect(DOCUMENT_TYPES).toContain(t);
    expect(mig.replace(/--.*$/gm, "")).not.toMatch(/drop table|drop column|delete from|truncate|grant |create policy|drop policy/i);
  });

  it("Meals lists only menu documents for the home; an overseer gets no Upload", async () => {
    await mount(<MealsTab careHome={HOME} />);
    expect(calls.docs[0]).toEqual(["fac-16", { entityType: "general", entityId: null }]);
    expect(text()).toContain("Winter menu");
    expect(text()).not.toContain("Association form");
    expect(text()).not.toContain("Inspection");
    expect(hasButton("Upload")).toBe(true);
    await act(async () => { root.unmount(); }); root = null;
    role.value = "home_overseer";
    await mount(<MealsTab careHome={HOME} />);
    expect(text()).toContain("Winter menu");
    expect(hasButton("Upload")).toBe(false);
  });

  it("Staff Association lists only its documents", async () => {
    await mount(<StaffAssociationTab careHome={HOME} />);
    expect(text()).toContain("Association form");
    expect(text()).not.toContain("Winter menu");
  });

  it("Appointments reads resident_transportation for the home's residents; upcoming first by default", async () => {
    await mount(<AppointmentsTab careHome={HOME} residents={RES} />);
    expect(calls.transport[0]).toEqual({ resident_id: { $in: ["r1", "r2"] } });
    const rows = [...document.querySelectorAll('[data-testid="care-home-appt-row"]')].map((r) => r.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Lab work");
    expect(rows[1]).toContain("Dentist");
    expect(text()).toContain("Needs outcome");
  });

  it("Appointments with no residents makes no request", async () => {
    await mount(<AppointmentsTab careHome={HOME} residents={[]} />);
    expect(calls.transport).toHaveLength(0);
    expect(text()).toContain("No residents are placed in this home.");
  });

  it("Maintenance shows walkthrough repairs and the maintenance log", async () => {
    await mount(<MaintenanceTab careHome={HOME} />);
    expect(calls.task[0]).toEqual({ facility_id: "fac-16" });
    expect(text()).toContain("Fix gate");
    expect(text()).not.toContain("LIC 602");
    expect(text()).not.toContain("Order gloves");
    expect(text()).toContain("MAINT LOG fac-16");
  });

  it("Daily Operations shows today's tasks, appointments and incidents", async () => {
    await mount(<DailyOpsTab careHome={HOME} residents={RES} />);
    expect(text()).toContain("Fix gate");
    expect(text()).toContain("Order gloves");
    expect(text()).not.toContain("Later");
    expect(text()).toContain("Lab work");
    expect(text()).not.toContain("Dentist");
    expect(text()).toContain("Fall");
    expect(calls.incidents[0]).toEqual({ care_home_id: "ch1" });
  });

  it("residentsInHome uses the active assignment on one of the home's beds", () => {
    const r = residentsInHome(RES, [{ resident_id: "r1", bed_id: "b1", status: "active" }, { resident_id: "r2", bed_id: "bX", status: "active" }], new Set(["b1"]));
    expect(r.map((x) => x.id)).toEqual(["r1"]);
  });
});
