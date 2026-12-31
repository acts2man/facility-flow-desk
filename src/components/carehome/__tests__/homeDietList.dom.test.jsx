// @vitest-environment jsdom
// Home Setup resident diets: shows each resident's saved diet and sends one resident's pick to home_diet_save.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const calls = [];
const LIST = [{ id: "res1", first_name: "Ann", last_name: "Lee", room_number: "2", diet_type: null, food_texture: null,
  food_allergies: ["peanuts"], allergies_text: "Keflex", diet_note: null, diet_order_date: null, diet_updated_at: null }];
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { rpc: async (name, args) => { calls.push({ name, args }); return name === "home_diet_list" ? { data: LIST, error: null } : { data: { ok: true }, error: null }; } },
}));
import HomeDietList from "@/components/carehome/HomeDietList";

let container; let root;
beforeEach(() => { calls.length = 0; container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });
const flush = async () => { for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const setSel = async (el, v) => { const s = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; await act(async () => { s.call(el, v); el.dispatchEvent(new Event("change", { bubbles: true })); }); };
const tick = async (el) => { await act(async () => { el.click(); }); };
const saveBtn = () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Save");

describe("Home diet list", () => {
  it("lists the resident and asks for the doctor's order date before saving a non-regular diet", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => { root.render(<QueryClientProvider client={qc}><HomeDietList facilityId="home-1" /></QueryClientProvider>); });
    await flush();
    expect(container.textContent).toContain("Ann Lee");
    expect(container.textContent).toContain("Keflex");
    expect(container.querySelector('input[aria-label="Ann food allergies"]').value).toBe("peanuts");
    await tick(container.querySelector('input[aria-label="Ann diet Diabetic"]'));
    await act(async () => { saveBtn().click(); });
    expect(calls.filter((c) => c.name === "home_diet_save")).toHaveLength(0);
    expect(container.textContent).toContain("Pick why");
    await setSel(container.querySelector('select[aria-label="Ann diabetic reason"]'), "doctor_ordered");
    await act(async () => { saveBtn().click(); });
    expect(calls.filter((c) => c.name === "home_diet_save")).toHaveLength(0);
    expect(container.textContent).toContain("date of the doctor's order");
  });
  it("saves a halal diet for a religious reason with no order date", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => { root.render(<QueryClientProvider client={qc}><HomeDietList facilityId="home-1" /></QueryClientProvider>); });
    await flush();
    await tick(container.querySelector('input[aria-label="Ann diet Halal"]'));
    await setSel(container.querySelector('select[aria-label="Ann halal reason"]'), "religious");
    await act(async () => { saveBtn().click(); });
    const save = calls.find((c) => c.name === "home_diet_save");
    expect(save.args).toMatchObject({ p_diet_type: "halal", p_diet_types: ["halal"], p_diet_reasons: { halal: "religious" }, p_order_date: null });
  });
  it("saves two diets at once, each with its own reason, and asks for the order date if either is doctor ordered", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => { root.render(<QueryClientProvider client={qc}><HomeDietList facilityId="home-1" /></QueryClientProvider>); });
    await flush();
    await tick(container.querySelector('input[aria-label="Ann diet Renal"]'));
    await tick(container.querySelector('input[aria-label="Ann diet Diabetic"]'));
    await setSel(container.querySelector('select[aria-label="Ann renal reason"]'), "doctor_ordered");
    await act(async () => { saveBtn().click(); });
    expect(container.textContent).toContain("Pick why");
    await setSel(container.querySelector('select[aria-label="Ann diabetic reason"]'), "personal_choice");
    await act(async () => { saveBtn().click(); });
    expect(calls.filter((c) => c.name === "home_diet_save")).toHaveLength(0);
    expect(container.textContent).toContain("date of the doctor's order");
    const d = container.querySelector('input[type="date"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    await act(async () => { setter.call(d, "2026-12-01"); d.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { saveBtn().click(); });
    expect(calls.find((c) => c.name === "home_diet_save").args).toMatchObject({
      p_diet_types: ["renal", "diabetic"], p_diet_reasons: { renal: "doctor_ordered", diabetic: "personal_choice" }, p_order_date: "2026-12-01" });
  });
});
