// @vitest-environment jsdom
// MissingDocumentsList: draws nothing while the switch is off, on a refusal, and when nothing is missing; otherwise lists labels.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

const rpc = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpc(...a) } }));

import MissingDocumentsList from "@/components/documents/MissingDocumentsList";

let root; let host;
async function mount(kind = "staff") {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient();
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <MissingDocumentsList kind={kind} id="abc" />
      </QueryClientProvider>,
    );
  });
  // let the two chained queries settle
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

beforeEach(() => rpc.mockReset());
afterEach(() => { act(() => root.unmount()); host.remove(); });

const onThen = (rows) => async (name) =>
  name === "document_requirements_enabled" ? { data: true, error: null } : rows;

describe("MissingDocumentsList", () => {
  it("switch off: draws nothing and asks only the switch", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    await mount();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("document_requirements_enabled");
    expect(host.innerHTML).toBe("");
  });

  it("switch on: lists the missing labels", async () => {
    rpc.mockImplementation(onThen({ data: [{ doc_type: "LIC501", label: "LIC501 form", sort_order: 30 }], error: null }));
    await mount();
    expect(host.textContent).toContain("Missing documents (1)");
    expect(host.textContent).toContain("LIC501 form");
    expect(rpc).toHaveBeenCalledWith("missing_staff_documents", { p_staff_id: "abc" });
  });

  it("a refusal draws nothing", async () => {
    rpc.mockImplementation(onThen({ data: null, error: { code: "42501" } }));
    await mount("resident");
    expect(rpc).toHaveBeenCalledWith("missing_resident_documents", { p_resident_id: "abc" });
    expect(host.innerHTML).toBe("");
  });

  it("nothing missing draws nothing", async () => {
    rpc.mockImplementation(onThen({ data: [], error: null }));
    await mount();
    expect(host.innerHTML).toBe("");
  });
});
