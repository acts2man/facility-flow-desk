// @vitest-environment jsdom
// Combined admission packet upload: one file stored, only the missing rows filled, a failed upload marks nothing.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const RID = "r1";

const h = vi.hoisted(() => ({ docs: [], created: [], updated: [], upload: null, resident: {} }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/lib/supabaseStorageClient", () => ({ uploadFileToSupabase: (...a) => h.upload(...a) }));
vi.mock("@/api/base44Client", () => {
  const ent = new Proxy({}, { get: (_t, name) => ({
    get: async () => h.resident,
    filter: async () => (name === "ResidentDocument" ? h.docs : []),
    list: async () => [],
    create: async (row) => { h.created.push(row); h.docs = [...h.docs, row]; return row; },
    update: async (_id, patch) => { h.updated.push(patch); h.resident = { ...h.resident, ...patch }; return {}; },
  }) });
  return { base44: { entities: ent }, default: { entities: ent } };
});

import AdmissionPacketSection from "@/components/compliance/AdmissionPacketSection";

async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(host);
  await act(async () => { root.render(<QueryClientProvider client={qc}><AdmissionPacketSection residentId={RID} /></QueryClientProvider>); });
  await act(async () => { await new Promise(r => setTimeout(r, 20)); });
  return host;
}
async function pickCombined(host, file) {
  const input = host.querySelector('input[accept="application/pdf"]');
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await new Promise(r => setTimeout(r, 30)); });
}
const pdf = new File(["x"], "packet.pdf", { type: "application/pdf" });

beforeEach(() => {
  h.docs = [{ resident_id: RID, document_type: "lic_604a", document_name: "604", file_url: "u/old.pdf" }];
  h.created = []; h.updated = []; h.resident = {};
  h.upload = vi.fn(async () => ({ success: true, file_url: "u/combined.pdf" }));
});

describe("combined admission packet upload", () => {
  it("stores one file, fills only the missing four rows, marks the packet signed", async () => {
    const host = await mount();
    expect(host.textContent).toContain("Were these all combined into one PDF?");
    await pickCombined(host, pdf);
    expect(h.upload).toHaveBeenCalledTimes(1);
    expect(h.created.map(r => r.document_type).sort()).toEqual(
      ["admission_agreement_addendum", "house_rules", "optional_fees_and_services", "rate_change_addendum"]);
    expect(new Set(h.created.map(r => r.file_url))).toEqual(new Set(["u/combined.pdf"]));
    expect(h.docs.find(d => d.document_type === "lic_604a").file_url).toBe("u/old.pdf");
    expect(h.updated[0].admission_packet_resolved_by).toContain("combined packet");
    expect(host.textContent).not.toContain("Were these all combined"); // all five present now
  });

  it("a failed upload creates no rows and does not mark the packet signed", async () => {
    h.upload = vi.fn(async () => ({ success: false, error: "boom" }));
    const host = await mount();
    await pickCombined(host, pdf);
    expect(h.created).toEqual([]);
    expect(h.updated).toEqual([]);
  });
});
