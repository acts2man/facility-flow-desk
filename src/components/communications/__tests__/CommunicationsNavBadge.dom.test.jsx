// @vitest-environment jsdom
// The Communications menu badge: shows the new-email count from the database
// for a seat that can open Emails, hides on the Emails page, while "view as" is
// on, and for a seat refused the page.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ auth: null, rows: [], calls: [], canOpen: true }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => state.auth }));
vi.mock("@/components/communications/NewEmailNotificationsProvider", () => ({
  useNewEmailNotifications: () => ({ inboxPrefs: {} }),
}));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { rpc: vi.fn(async (name, args) => { state.calls.push([name, args]); return { data: state.rows, error: null }; }) },
}));
vi.mock("@/lib/newEmailAlerts", async (orig) => {
  const real = await orig();
  return { ...real, canOpenEmailsPage: () => state.canOpen };
});

import CommunicationsNavBadge from "@/components/communications/CommunicationsNavBadge";

let host; let root;

async function render(pathname) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[pathname]}><CommunicationsNavBadge /></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return (host.textContent || "").trim();
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("comms-emails-last-seen:u1", "2026-12-15T00:00:00.000Z");
  state.auth = { actualUser: { id: "u1" }, user: { id: "u1", role: "user" }, functionalRole: "accounting_manager", isImpersonating: false };
  state.rows = [{ inbox_key: "billing", thread_count: 4 }, { inbox_key: "workforce", thread_count: 50 }];
  state.calls = [];
  state.canOpen = true;
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("CommunicationsNavBadge", () => {
  it("shows the count from the database, since the stored last visit", async () => {
    expect(await render("/")).toBe("4");
    expect(state.calls[0]).toEqual(["communication_new_email_counts", { p_since: "2026-12-15T00:00:00.000Z" }]);
  });
  it("hides on the Emails page and moves the last-seen time to now", async () => {
    expect(await render("/communications")).toBe("");
    expect(state.calls.length).toBe(0);
    expect(localStorage.getItem("comms-emails-last-seen:u1")).not.toBe("2026-12-15T00:00:00.000Z");
  });
  it("hides while viewing as someone else", async () => {
    state.auth.isImpersonating = true;
    expect(await render("/")).toBe("");
    expect(state.calls.length).toBe(0);
  });
  it("hides for a seat that cannot open Emails", async () => {
    state.canOpen = false;
    expect(await render("/")).toBe("");
    expect(state.calls.length).toBe(0);
  });
  it("first visit ever starts counting from now (no flood)", async () => {
    localStorage.clear();
    await render("/");
    const since = state.calls[0]?.[1]?.p_since;
    expect(Date.now() - Date.parse(since)).toBeLessThan(5000);
  });
});
