// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

const FOCUS = "aaaa0000-0000-0000-0000-000000000001";
const OTHER = "aaaa0000-0000-0000-0000-000000000002";
const st = vi.hoisted(() => ({ repairs: [], waiting: [], proofOn: true }));
vi.mock("@/lib/overseerMaintenanceApi", () => ({
  listRepairs: async () => ({ ok: true, repairs: st.repairs }),
  markOnIt: async () => ({ ok: true }), takeOver: async () => ({ ok: true }), closeRepair: async () => ({ ok: true }),
  getClosePhotoSetting: async () => ({ ok: true, setting: "optional" }), uploadClosingPhoto: async () => ({ ok: true }),
  listMembers: async () => ({ ok: true, members: [] }), reassignRepair: async () => ({ ok: true }), askQuestion: async () => ({ ok: true }),
  listVendors: async () => ({ ok: true, vendors: [{ id: "v1", name: "Cesar Salas", specialty: "Appliances" }] }),
  signPhotoPaths: async () => ({}), signAttachmentUrls: async () => ({}), requestRoute: async () => ({ ok: true }), setFixedBy: async () => ({ ok: true }), vendorQueue: async () => ({ ok: true, vendors: [] }),
  listWorkOrders: async () => ({ ok: true, orders: [] }), vendorJobs: async () => ({ ok: true, jobs: [] }),
  recordWorkOrder: async () => ({ ok: true }), recordVendorBill: async () => ({ ok: true }),
}));
vi.mock("@/lib/maintenanceProofApi", () => ({
  proofEnabled: async () => ({ ok: true, enabled: st.proofOn }),
  proofReviewQueue: async () => ({ ok: true, repairs: st.waiting }),
}));
vi.mock("@/components/overseer/MaintenanceProofPanel", () => ({ default: () => null }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
import RepairQueue, { FOCUS_MISSING_TEXT } from "@/components/overseer/RepairQueue";

const waiting = (id) => ({ task_id: id, home_number: "7", home_name: "Maple Home", item_label: "Leaking faucet", assigned_name: "Olive", photo_count: 2 });
const forwarded = (id) => ({ task_id: id, home_number: "8", home_name: "Cedar Home", item_label: "Broken door", status: "pending", assigned_name: "Pat", due_date: "2026-12-10", photo_count: 0, urgent: false });

async function mount(props) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<RepairQueue isLeadership {...props} />); });
  await act(async () => {});
  await act(async () => {});
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
  st.repairs = []; st.waiting = []; st.proofOn = true;
  Element.prototype.scrollIntoView = vi.fn();
});

describe("RepairQueue: the repair the alert link names", () => {
  it("outlines and scrolls to a repair that is waiting for approval", async () => {
    st.waiting = [waiting(FOCUS), waiting(OTHER)];
    const el = await mount({ focusTaskId: FOCUS });
    const li = el.querySelector(`#repair-${FOCUS}`);
    expect(li).toBeTruthy();
    expect(li.className).toContain("ring-2");
    expect(el.querySelector(`#repair-${OTHER}`).className).not.toContain("ring-2");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(el.textContent).not.toContain(FOCUS_MISSING_TEXT);
  });
  it("outlines a forwarded repair in the open list too", async () => {
    st.repairs = [forwarded(FOCUS)];
    const el = await mount({ focusTaskId: FOCUS });
    expect(el.querySelector(`#repair-${FOCUS}`).className).toContain("ring-2");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
  it("says so when the repair is on neither list, instead of showing nothing", async () => {
    st.waiting = [waiting(OTHER)];
    const el = await mount({ focusTaskId: FOCUS });
    expect(el.textContent).toContain(FOCUS_MISSING_TEXT);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });
  it("without a link the screen is exactly as before: no outline, no notice, no scrolling", async () => {
    st.waiting = [waiting(FOCUS)]; st.repairs = [forwarded(OTHER)];
    const el = await mount({});
    expect(el.querySelector("li.ring-2")).toBeNull();
    expect(el.textContent).not.toContain(FOCUS_MISSING_TEXT);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });
  it("does not claim 'missing' before the approval list has answered (switch off: only the open list)", async () => {
    st.proofOn = false; st.repairs = [forwarded(FOCUS)];
    const el = await mount({ focusTaskId: FOCUS });
    expect(el.textContent).not.toContain(FOCUS_MISSING_TEXT);
    expect(el.querySelector(`#repair-${FOCUS}`).className).toContain("ring-2");
  });
});
