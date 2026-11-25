import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

vi.mock("@/api/base44Client", () => ({ base44: { entities: { ResidentContact: { filter: () => Promise.resolve([]) } } }, default: {} }));

import CaseWorkerCard from "@/components/residents/CaseWorkerCard";

const SRC = readFileSync("src/components/residents/CaseWorkerCard.jsx", "utf8");

describe("CaseWorkerCard", () => {
  it("shows the Case Worker box with the empty state and an Add button for any resident", () => {
    const qc = new QueryClient();
    const html = renderToString(<QueryClientProvider client={qc}><CaseWorkerCard residentId="r-1" /></QueryClientProvider>);
    const text = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Case Worker");
    expect(text).toContain("No case worker on file");
    expect(text).toContain("Add");
  });

  it("has no billing reads and shares the contacts query key and caseworker type", () => {
    expect(SRC).not.toMatch(/BillingProfile|PayerAlias|payerCanonical|Invoice|Payment/);
    expect(SRC).toContain('["resident-contacts", residentId]');
    expect(SRC).toContain("CASEWORKER_TYPE");
    expect(SRC).toContain("ResidentContact.update(caseWorker.id");
    expect(SRC).toContain("emailError(form.email)");
    expect(SRC).toContain("disabled={!form.name.trim()");
  });
});
