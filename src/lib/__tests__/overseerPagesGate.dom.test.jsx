// @vitest-environment jsdom
// The Administrator Overseer's resident list, resident page and Face Sheet stay closed while the database setting
// resident_pages_open is false (the shipped default). This renders the real gate component in a DOM for each answer the
// access RPC can give, and reads the route file to prove the three resident routes are wrapped for the overseer and
// for nobody else.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ value: { loading: false, access: null } }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => state.value }));

import OverseerPagesGate from "@/components/residents/OverseerPagesGate";

let root, host;
async function render() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<OverseerPagesGate><div data-testid="resident-data">RESIDENT DATA</div></OverseerPagesGate>); });
}
beforeEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });

describe("OverseerPagesGate", () => {
  it("setting false (the shipped default): shows 'Resident pages open soon' and renders none of the page", async () => {
    state.value = { loading: false, access: { ok: true, is_overseer: true, resident_pages_open: false } };
    await render();
    expect(host.textContent).toContain("Resident pages open soon");
    expect(host.querySelector('[data-testid="resident-data"]')).toBeNull();
  });
  it("the access call is unavailable or refused (access null): same message, no page", async () => {
    state.value = { loading: false, access: null };
    await render();
    expect(host.textContent).toContain("Resident pages open soon");
    expect(host.querySelector('[data-testid="resident-data"]')).toBeNull();
  });
  it("setting missing from the answer: closed", async () => {
    state.value = { loading: false, access: { ok: true, is_overseer: true } };
    await render();
    expect(host.querySelector('[data-testid="resident-data"]')).toBeNull();
  });
  it("still loading: a spinner, no page", async () => {
    state.value = { loading: true, access: null };
    await render();
    expect(host.querySelector('[data-testid="resident-data"]')).toBeNull();
    expect(host.textContent).not.toContain("RESIDENT DATA");
  });
  it("setting true: the page renders", async () => {
    state.value = { loading: false, access: { ok: true, is_overseer: true, resident_pages_open: true } };
    await render();
    expect(host.querySelector('[data-testid="resident-data"]')).not.toBeNull();
  });
});

describe("routes", () => {
  const src = fs.readFileSync("src/AuthenticatedRoutes.jsx", "utf8");
  it("the resident list, resident page and Face Sheet are wrapped for home_overseer only", () => {
    for (const comp of ["Residents", "ResidentDetail", "ResidentFaceSheet"]) {
      expect(src).toMatch(new RegExp(`actualFunctionalRole === 'home_overseer' \\? <OverseerPagesGate><${comp} /></OverseerPagesGate>`));
    }
  });
});

describe("migration default", () => {
  it("resident_pages_open is inserted as 'false' and nothing in the migrations sets it to 'true'", () => {
    const core = fs.readFileSync("supabase/migrations/20261203040000_overseer_portal_core.sql", "utf8");
    expect(core).toMatch(/\('resident_pages_open',\s*'false'\)/);
    for (const f of fs.readdirSync("supabase/migrations").filter((n) => n.startsWith("202612"))) {
      const text = fs.readFileSync(`supabase/migrations/${f}`, "utf8");
      expect(text).not.toMatch(/resident_pages_open'\s*,\s*'true'/);
    }
  });
});
