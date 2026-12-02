// @vitest-environment jsdom
// Compliance tab writes, in a real DOM: a LIC record changes ONLY by saving a new expiration date
// (Update Date, or Renew + Upload which also needs the scanned file). Nothing is written without a date.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const calls = vi.hoisted(() => ({ list: [] }));
const records = vi.hoisted(() => ({ 602: [], 603: [], 625: [] }));

vi.mock("@/api/base44Client", () => {
  const entity = (n) => ({
    filter: async () => records[n],
    update: async (id, data) => { calls.list.push({ op: "update", entity: n, id, data }); return { id, ...data }; },
    create: async (data) => { calls.list.push({ op: "create", entity: n, data }); return { id: "new", ...data }; },
    delete: async () => { calls.list.push({ op: "delete" }); },
  });
  return { base44: { entities: {
    LIC602Record: entity(602), LIC603Record: entity(603), LIC625Record: entity(625),
    ResidentDocument: { create: async (data) => { calls.list.push({ op: "create", entity: "ResidentDocument", data }); return { id: "doc1" }; } },
  } } };
});
vi.mock("@/lib/supabaseStorageClient", () => ({ uploadFileToSupabase: async () => ({ success: true, file_url: "https://x/f.pdf" }) }));
vi.mock("@/components/ui/StorageLink", () => ({ default: ({ children }) => <a>{children}</a> }));

import OverseerComplianceTab from "@/components/overseer/resident/OverseerComplianceTab";

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const setValue = (el, value) => {
  const proto = Object.getPrototypeOf(el);
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
const buttonByText = (text, scope = document) => [...scope.querySelectorAll("button")].find((b) => b.textContent.trim() === text);

let root, host;
async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><OverseerComplianceTab resident={{ id: "res-1" }} /></QueryClientProvider>); });
  await flush();
}

beforeEach(() => {
  calls.list.length = 0;
  records[602] = [{ id: "r602", created_date: "2026-01-01", expiration_date: "2027-06-01", status: "active" }];
  records[603] = []; records[625] = [];
  document.body.innerHTML = "";
});

describe("OverseerComplianceTab writes", () => {
  it("renders exactly the three LIC cards", async () => {
    await mount();
    const text = host.textContent;
    expect(text).toContain("LIC 602 Status");
    expect(text).toContain("LIC 603 Status");
    expect(text).toContain("LIC 625 Status");
    expect(text).not.toMatch(/Wrap|Admission|Intake|Documents/);
    expect(buttonByText("Renew + Upload")).toBeTruthy();
    expect([...host.querySelectorAll("button")].map((b) => b.textContent.trim()).filter((t) => t === "Add").length).toBe(2);
  });

  const typeDate = async (v) => {
    const input = document.body.querySelector('input[type="date"]');
    await act(async () => { setValue(input, v); });
  };
  const click = async (el) => { await act(async () => { el.click(); }); await flush(); };

  it("Update Date saves only the new expiration date and its derived status", async () => {
    await mount();
    await click(buttonByText("Update Date"));
    await typeDate("2031-01-15");
    await click(buttonByText("Save", document.body));
    expect(calls.list).toEqual([{ op: "update", entity: 602, id: "r602", data: { expiration_date: "2031-01-15", status: "active" } }]);
  });

  it("with the date cleared, Save is disabled and nothing is written", async () => {
    await mount();
    await click(buttonByText("Update Date"));
    await typeDate("");
    const save = buttonByText("Save", document.body);
    expect(save.disabled).toBe(true);
    await click(save);
    expect(calls.list).toEqual([]);
  });

  it("Add on a card with no record creates it from a date alone", async () => {
    await mount();
    const addButtons = [...host.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Add");
    await click(addButtons[0]); // LIC 603 card
    await typeDate("2031-02-01");
    await click(buttonByText("Save", document.body));
    expect(calls.list).toEqual([{ op: "create", entity: 603, data: { resident_id: "res-1", expiration_date: "2031-02-01", status: "active" } }]);
  });

  it("Renew + Upload cannot confirm without BOTH the scanned file and the new date", async () => {
    await mount();
    await click(buttonByText("Renew + Upload"));
    const confirm = buttonByText("Confirm Renewal", document.body);
    expect(confirm.disabled).toBe(true);
    await typeDate("2031-03-01");
    expect(buttonByText("Confirm Renewal", document.body).disabled).toBe(true); // date but no file
    await click(buttonByText("Confirm Renewal", document.body));
    expect(calls.list).toEqual([]);
  });

  it("Renew + Upload with file and date records the LIC document and updates the record, nothing else", async () => {
    await mount();
    await click(buttonByText("Renew + Upload"));
    const fileInput = document.body.querySelector('input[type="file"]');
    const file = new File(["x"], "scan.pdf", { type: "application/pdf" });
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    await act(async () => { fileInput.dispatchEvent(new Event("change", { bubbles: true })); });
    await typeDate("2031-03-01");
    await click(buttonByText("Confirm Renewal", document.body));
    expect(calls.list.map((c) => `${c.op}:${c.entity}`)).toEqual(["create:ResidentDocument", "update:602"]);
    expect(calls.list[0].data.document_type).toBe("lic_602");
    const upd = calls.list[1];
    expect(Object.keys(upd.data).sort()).toEqual(["document_id", "document_url", "expiration_date", "renewed_at", "status"]);
    expect(upd.data.expiration_date).toBe("2031-03-01");
  });
});
