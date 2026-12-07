// @vitest-environment jsdom
// The overseer's "Ask for more time" form and the approver's inbox, rendered for real in a DOM with the three database calls mocked.
// Behaviour of the database itself is proven by scripts/verify-overseer-extension-requests-sql.sh.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ mine: null, inbox: [], submitted: [], decided: [] }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/lib/taskExtensionsApi", () => ({
  getMyExtensionRequest: async () => state.mine,
  submitExtensionRequest: async (a) => { state.submitted.push(a); return { ok: true }; },
  listExtensionInbox: async () => state.inbox,
  decideExtensionRequest: async (a) => { state.decided.push(a); return { claimed: true, status: a.decision, dueDate: null }; },
}));

import ExtensionRequestPanel from "@/components/tasks/ExtensionRequestPanel";
import ExtensionInboxCard from "@/components/tasks/ExtensionInboxCard";

const task = { id: "t1", due_date: "2099-12-10", status: "pending", assigned_to: "u1", task_type: "task" };
let root, host;
async function mount(el) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
async function type(el, value) {
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(() => {
  if (root) act(() => root.unmount());
  if (host) host.remove();
  root = host = null;
  state.mine = null; state.inbox = []; state.submitted = []; state.decided = [];
});

describe("ExtensionRequestPanel", () => {
  it("send stays disabled until there is a later date and a 20+ character reason, then files exactly one request", async () => {
    await mount(<ExtensionRequestPanel task={task} formOpen />);
    const send = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Send request"));
    expect(send.disabled).toBe(true);
    await type(host.querySelector("input[type=date]"), "2099-12-14");
    await type(host.querySelector("textarea"), "too short");
    expect(send.disabled).toBe(true);
    await type(host.querySelector("textarea"), "The part is on back order until the 13th.");
    expect(send.disabled).toBe(false);
    await act(async () => { send.click(); });
    expect(state.submitted).toEqual([{ taskId: "t1", newDueDate: "2099-12-14", reason: "The part is on back order until the 13th." }]);
  });
  it("a date on or before the current due date keeps send disabled", async () => {
    await mount(<ExtensionRequestPanel task={task} formOpen />);
    await type(host.querySelector("input[type=date]"), "2099-12-10");
    await type(host.querySelector("textarea"), "The part is on back order until the 13th.");
    expect([...host.querySelectorAll("button")].find((b) => b.textContent.includes("Send request")).disabled).toBe(true);
  });
  it("once a request exists the form is gone and the status shows (one request per task)", async () => {
    state.mine = { id: "r1", status: "pending", requested_due_date: "2099-12-14", previous_due_date: "2099-12-10" };
    await mount(<ExtensionRequestPanel task={task} formOpen />);
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.querySelector("[data-testid=extension-status]").textContent).toContain("Waiting for approval");
  });
  it("a declined request shows the reason and offers no second form", async () => {
    state.mine = { id: "r1", status: "declined", resolution_note: "Finish by Friday.", requested_due_date: "2099-12-14", previous_due_date: "2099-12-10" };
    await mount(<ExtensionRequestPanel task={task} formOpen />);
    expect(host.textContent).toContain("Declined: Finish by Friday.");
    expect(host.querySelector("textarea")).toBeNull();
  });
  it("closed slot and no request: renders nothing", async () => {
    await mount(<ExtensionRequestPanel task={task} formOpen={false} />);
    expect(host.textContent).toBe("");
  });
});

describe("ExtensionInboxCard", () => {
  const row = { request_id: "r1", task_id: "t1", task_title: "Fire drill log", requester_name: "Pat Overseer", previous_due_date: "2099-12-10", requested_due_date: "2099-12-14", reason: "Waiting on the fire marshal's visit." };
  it("renders nothing for a login with no requests to decide", async () => {
    await mount(<ExtensionInboxCard />);
    expect(host.textContent).toBe("");
  });
  it("approve sends the decision with no note; decline needs a reason first", async () => {
    state.inbox = [row];
    await mount(<ExtensionInboxCard />);
    expect(host.textContent).toContain("Pat Overseer");
    expect(host.textContent).toContain("Fire drill log");
    const btn = (label) => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
    await act(async () => { btn("Decline").click(); });
    expect(btn("Send decline").disabled).toBe(true);
    await type(host.querySelector("input"), "Finish it by Friday.");
    expect(btn("Send decline").disabled).toBe(false);
    await act(async () => { btn("Send decline").click(); });
    expect(state.decided).toEqual([{ requestId: "r1", decision: "declined", note: "Finish it by Friday." }]);
  });
  it("approve", async () => {
    state.inbox = [row];
    await mount(<ExtensionInboxCard />);
    await act(async () => { [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Approve").click(); });
    expect(state.decided).toEqual([{ requestId: "r1", decision: "approved", note: null }]);
  });
});
