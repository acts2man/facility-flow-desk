// @vitest-environment jsdom
// The overseer's "Ask for more time" form and the approver's inbox, rendered for real in a DOM with the three database calls mocked.
// Behaviour of the database itself is proven by scripts/verify-overseer-extension-requests-sql.sh.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ mine: [], inbox: [], submitted: [], decided: [], free: true }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/lib/taskExtensionsApi", () => ({
  getMyExtensionRequests: async () => state.mine,
  getFreeExtensionAvailable: async () => state.free,
  submitExtensionRequest: async (a) => { state.submitted.push(a); return { ok: true }; },
  listExtensionInbox: async () => state.inbox,
  decideExtensionRequest: async (a) => { state.decided.push(a); return { claimed: true, status: a.decision, dueDate: null }; },
}));

import { addDays } from "@/lib/taskExtensions";
import { todayLA } from "@/lib/dateLA";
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
  state.mine = []; state.inbox = []; state.submitted = []; state.decided = []; state.free = true;
});

const secondTask = task; // the database says state.free = false for these tests; the task's own dates play no part
const sendBtn = () => [...host.querySelectorAll("button")].find((b) => /^(Move the date|Send request|Send)$/.test(b.textContent.trim()));

describe("ExtensionRequestPanel", () => {
  it("FREE extension: no date yet = neutral button and a note explaining both routes; a date within 7 days = Move the date, and one request is filed", async () => {
    await mount(<ExtensionRequestPanel task={task} formOpen />);
    expect(sendBtn().textContent).toBe("Send");
    expect(host.querySelector("input[type=date]").max).toBe(""); // no cap on the picker: a date further out goes to an approver
    expect(host.querySelector("[data-testid=extension-mode-note]").textContent).toMatch(/up to 7 days.*takes effect now.*uses your one extension.*further out goes to an approver.*not used up/);
    expect(sendBtn().disabled).toBe(true);
    await type(host.querySelector("input[type=date]"), "2099-12-14");
    expect(sendBtn().textContent).toBe("Move the date");
    expect(host.querySelector("[data-testid=extension-mode-note]").textContent).toMatch(/uses your one extension on this task: it takes effect now/);
    await type(host.querySelector("textarea"), "too short");
    expect(sendBtn().disabled).toBe(true);
    await type(host.querySelector("textarea"), "The part is on back order until the 13th.");
    expect(sendBtn().disabled).toBe(false);
    await act(async () => { sendBtn().click(); });
    expect(state.submitted).toEqual([{ taskId: "t1", newDueDate: "2099-12-14", reason: "The part is on back order until the 13th." }]);
  });
  it("exactly 7 days after the due date still moves the date at once; 8 days is NOT refused any more: it becomes a request to an approver that does not use up the free extension", async () => {
    await mount(<ExtensionRequestPanel task={task} formOpen />);
    await type(host.querySelector("textarea"), "The part is on back order until the 13th.");
    await type(host.querySelector("input[type=date]"), "2099-12-17");
    expect(sendBtn().disabled).toBe(false);
    expect(sendBtn().textContent).toBe("Move the date");
    await type(host.querySelector("input[type=date]"), "2099-12-18");
    expect(sendBtn().disabled).toBe(false);
    expect(sendBtn().textContent).toBe("Send request");
    expect(host.querySelector("[data-testid=extension-mode-note]").textContent).toMatch(/more than 7 days after the current due date, so it goes to an approver.*does NOT use up your one extension/);
    expect(host.textContent).not.toMatch(/at most 7 days/);
    await type(host.querySelector("input[type=date]"), "2099-12-10");
    expect(sendBtn().disabled).toBe(true); // a date on or before the current one is still refused
  });
  it("a task already 10 days overdue: every date she can pick is more than 7 days out, so the form offers Send request and she can file it (no dead end); 7 overdue still moves at once, 8 overdue goes to an approver", async () => {
    const dueAgo = (n) => addDays(todayLA(), -n);
    const pick = async (n) => {
      if (host) { act(() => root.unmount()); host.remove(); host = null; }
      await mount(<ExtensionRequestPanel task={{ ...task, due_date: dueAgo(n) }} formOpen />);
      await type(host.querySelector("input[type=date]"), todayLA());
      await type(host.querySelector("textarea"), "The vendor could not deliver until this week, sorry.");
      return sendBtn();
    };
    let b = await pick(10);
    expect(b.textContent).toBe("Send request"); expect(b.disabled).toBe(false);
    b = await pick(8);
    expect(b.textContent).toBe("Send request"); expect(b.disabled).toBe(false);
    b = await pick(7);
    expect(b.textContent).toBe("Move the date"); expect(b.disabled).toBe(false);
    b = await pick(6);
    expect(b.textContent).toBe("Move the date");
    // the picker never offers a date in the past
    expect(host.querySelector("input[type=date]").min).toBe(todayLA());
  });
  it("an EXECUTIVE already moved the date (original_due_date is set) but she has not extended: still her free extension for a date within 7 days", async () => {
    state.free = true;
    await mount(<ExtensionRequestPanel task={{ ...task, original_due_date: "2099-12-03" }} formOpen />);
    await type(host.querySelector("input[type=date]"), "2099-12-12");
    expect(sendBtn().textContent).toContain("Move the date");
    expect(host.querySelector("[data-testid=extension-mode-note]").textContent).toMatch(/uses your one extension.*takes effect now/);
  });
  it("she already used her free extension (then someone moved the date): the screen says approval for any date, whatever the task's dates look like", async () => {
    state.free = false;
    await mount(<ExtensionRequestPanel task={{ ...task, original_due_date: null }} formOpen />);
    expect(sendBtn().textContent).toContain("Send request");
    expect(host.querySelector("input[type=date]").max).toBe("");
    expect(host.querySelector("[data-testid=extension-mode-note]").textContent).toMatch(/already used your one extension/);
    await type(host.querySelector("input[type=date]"), "2099-12-12"); // even a date within 7 days
    expect(sendBtn().textContent).toBe("Send request");
  });
  it("when the database cannot say (not applied yet / call failed) the form words itself neutrally and enforces no cap on the screen", async () => {
    state.free = null;
    await mount(<ExtensionRequestPanel task={task} formOpen />);
    expect(sendBtn().textContent).toBe("Send");
    expect(host.querySelector("input[type=date]").max).toBe("");
    expect(host.querySelector("[data-testid=extension-mode-note]").textContent).toMatch(/system decides/);
    await type(host.querySelector("input[type=date]"), "2099-12-12");
    expect(sendBtn().textContent).toBe("Send"); // unknown stays neutral whatever date is picked
  });
  it("SECOND request (her free extension is used): no seven-day cap, the button says send request, and the note says an approver decides", async () => {
    state.free = false;
    await mount(<ExtensionRequestPanel task={secondTask} formOpen />);
    expect(sendBtn().textContent).toContain("Send request");
    expect(host.querySelector("input[type=date]").max).toBe("");
    expect(host.querySelector("[data-testid=extension-mode-note]").textContent).toMatch(/needs an approver/);
    await type(host.querySelector("input[type=date]"), "2100-02-01");
    await type(host.querySelector("textarea"), "The permit office is closed until February.");
    expect(sendBtn().disabled).toBe(false);
  });
  it("while a request is waiting the form is gone and the status shows (one at a time)", async () => {
    state.free = false;
    state.mine = [{ id: "r1", status: "pending", kind: "approval", requested_due_date: "2099-12-14", previous_due_date: "2099-12-10" }];
    await mount(<ExtensionRequestPanel task={secondTask} formOpen />);
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.querySelector("[data-testid=extension-status]").textContent).toContain("Waiting for approval");
  });
  it("AFTER A DECLINE the reason shows and the form is still there, so she can ask again", async () => {
    state.mine = [{ id: "r2", status: "declined", kind: "approval", resolution_note: "Finish by Friday.", requested_due_date: "2099-12-14", previous_due_date: "2099-12-10" },
      { id: "r1", status: "applied", kind: "self_service", requested_due_date: "2099-12-10", previous_due_date: "2099-12-03" }];
    await mount(<ExtensionRequestPanel task={secondTask} formOpen />);
    expect(host.textContent).toContain("Declined: Finish by Friday.");
    expect(host.textContent).toContain("You may ask again");
    expect(host.querySelector("textarea")).not.toBeNull();
  });
  it("closed slot and no request: renders nothing; closed slot after a decision: just the status line", async () => {
    await mount(<ExtensionRequestPanel task={task} formOpen={false} />);
    expect(host.textContent).toBe("");
    host.remove(); host = null;
    state.mine = [{ id: "r1", status: "applied", kind: "self_service", requested_due_date: "2099-12-10", previous_due_date: "2099-12-03" }];
    await mount(<ExtensionRequestPanel task={secondTask} formOpen={false} />);
    expect(host.textContent).toContain("first extension was applied");
    expect(host.querySelector("textarea")).toBeNull();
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
