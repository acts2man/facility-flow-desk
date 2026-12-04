// @vitest-environment jsdom
// The Administrator Overseer's Staff tab (owner decision 2026-12-04): a VIEW-ONLY list of the people at her home, showing only
// name, role, status, phone and email. No Add Staff, no stat tiles, no photo, no flags, no click-through. Every other role keeps
// the tab it had. This renders the REAL StaffTab in a DOM for the overseer and for a role that is not an overseer.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const HOME = "11111111-1111-4111-8111-111111111111";
const OTHER_HOME = "22222222-2222-4222-8222-222222222222";
const STAFF = [
  // assigned to this home
  { id: "s1", first_name: "Ann", last_name: "Assigned", role: "caregiver", status: "active", assigned_facility_id: HOME, contact_email: "ann@example.test", contact_phone: "555-0101", profile_image_url: "https://img.test/a.png", has_pay_rate: true },
  // holds an active role row at this home but is assigned to another home (the view blanks that id for her)
  { id: "s2", first_name: "Rae", last_name: "RoleRow", role: "caregiver", status: "active", assigned_facility_id: null, contact_email: "rae@example.test", contact_phone: null },
  // on a shift here this pay period only (a floater): in the database view for the board, NOT on this home's Staff tab
  { id: "s3", first_name: "Flo", last_name: "Floater", role: "caregiver", status: "active", assigned_facility_id: null, contact_email: null, contact_phone: "555-0103" },
  // at a different home of hers
  { id: "s4", first_name: "Otto", last_name: "OtherHome", role: "caregiver", status: "active", assigned_facility_id: OTHER_HOME, contact_email: "otto@example.test", contact_phone: "555-0104" },
];
const state = vi.hoisted(() => ({ role: "home_overseer", calls: { roleRows: 0, users: 0 } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role, user: { email: "me@x.test", role: "user" } }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/components/carehome/CareHomeFilesSection", () => ({ default: () => null }));
vi.mock("@/api/base44Client", () => {
  const ent = {
    Staff: { list: async () => STAFF, filter: async () => [], update: async () => ({}), create: async () => ({}) },
    User: { list: async () => { state.calls.users += 1; return []; } },
    StaffRoleAssignment: {
      filter: async (q = {}) => { state.calls.roleRows += 1; return q.facility_id === HOME ? [{ id: "r1", staff_id: "s2", facility_id: HOME, status: "active" }] : []; },
      create: async () => ({}), update: async () => ({}),
    },
    FunctionalAssignment: { filter: async () => [], create: async () => ({}), update: async () => ({}) },
  };
  return { base44: { entities: ent }, default: { entities: ent } };
});

import StaffTab from "@/components/carehome/StaffTab";

let root, host;
async function render(role) {
  state.role = role;
  state.calls = { roleRows: 0, users: 0 };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(<QueryClientProvider client={qc}><StaffTab careHome={{ id: "ch1", facility_id: HOME }} canManage={true} /></QueryClientProvider>);
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
beforeEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });

describe("StaffTab for the Administrator Overseer", () => {
  it("lists the people assigned to this home or holding an active role row here, and nobody else", async () => {
    await render("home_overseer");
    const t = host.textContent;
    expect(t).toContain("Ann Assigned");
    expect(t).toContain("Rae RoleRow");
    expect(t).not.toContain("Flo Floater");
    expect(t).not.toContain("Otto OtherHome");
    expect(t).toContain("Staff Members (2)");
  });
  it("shows name, role, status, phone and email only", async () => {
    await render("home_overseer");
    const t = host.textContent;
    expect(t).toContain("ann@example.test");
    expect(t).toContain("555-0101");
    expect(t).toContain("rae@example.test");
    expect(host.querySelectorAll("img").length).toBe(0);
    expect(t).not.toContain("Float/Roaming");
    expect(t).not.toContain("Last clock-in");
    expect(t).not.toContain("Active Staff");
    expect(t).not.toContain("Caregivers");
  });
  it("has no Add Staff button, no dialog, no input, and nothing clickable", async () => {
    await render("home_overseer");
    expect(host.textContent).not.toContain("Add Staff");
    expect(host.querySelectorAll("button").length).toBe(0);
    expect(host.querySelectorAll("a").length).toBe(0);
    expect(host.querySelectorAll("input, select, textarea").length).toBe(0);
    expect(state.calls.users).toBe(0); // the "choose a user" list is never loaded for her
  });
  it("reads the role rows for this home through the role-assignment directory call, once", async () => {
    await render("home_overseer");
    expect(state.calls.roleRows).toBe(1);
  });
});

describe("StaffTab for every other role", () => {
  it("home_director: unchanged - stat tiles and Add Staff are still there, and no role-row query is made", async () => {
    await render("home_director");
    const t = host.textContent;
    expect(t).toContain("Active Staff");
    expect(t).toContain("Add Staff");
    expect(state.calls.roleRows).toBe(0);
  });
  it("executive_director: unchanged - same tab, same Add Staff button", async () => {
    await render("executive_director");
    expect(host.textContent).toContain("Add Staff");
    expect(host.textContent).toContain("Active Staff");
    expect(state.calls.roleRows).toBe(0);
  });
});
