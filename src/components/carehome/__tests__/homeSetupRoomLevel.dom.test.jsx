// @vitest-environment jsdom
// Home setup (owner decision 2026-12-30): one hospice-waiver question per house and ONE setting per bedroom (Bedridden,
// Ambulatory or Non-ambulatory). Mounts the real HomeSetupTab and records what Save sends. Before the database change lands the
// screen falls back to the old seven-argument save so nothing else is lost.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import fs from "node:fs";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const calls = [];
let missingNew = false;
let failSave = null;
const SETUP = {
  bathrooms: 2, living_rooms: 1, staff_rooms: 1, other_notes: null,
  hospice_waiver: "yes",
  rooms: [
    { id: "r1", room_number: "1", room_type: "private", capacity: 1, care_kind: null, mobility: "ambulatory", room_level: "ambulatory" },
    { id: "r2", room_number: "2", room_type: "shared_female", capacity: 2, care_kind: "bedridden", mobility: "non_ambulatory" },
  ],
};
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: async (name, args) => {
      calls.push({ name, args });
      if (name === "home_setup_read") return { data: SETUP, error: null };
      if (failSave && name === "home_setup_save_levels") return { data: null, error: failSave };
      if (missingNew && name === "home_setup_save_levels") return { data: null, error: { code: "PGRST202" } };
      return { data: { ok: true }, error: null };
    },
  },
}));

vi.mock("@/lib/AuthContext", () => ({ useReadOnlyMode: () => false, useAuth: () => ({ actualFunctionalRole: "home_overseer" }) }));
import HomeSetupTab, { roomLevel } from "@/components/carehome/HomeSetupTab";

let container; let root;
beforeEach(() => { calls.length = 0; missingNew = false; failSave = null; container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

const flush = async () => { for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><HomeSetupTab facilityId="home-1" /></QueryClientProvider>); });
  await flush();
}
const selects = (n) => container.querySelectorAll('[data-testid="home-setup-room"]')[n].querySelectorAll("select");
const pick = async (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new Event("change", { bubbles: true })); });
};
const clickSave = async () => {
  const btn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Save");
  await act(async () => { btn.click(); });
  await flush();
};

describe("Home setup hospice waiver and room setting", () => {
  it("roomLevel: the new answer wins, otherwise the old settings", () => {
    expect(roomLevel({ room_level: "ambulatory", care_kind: "bedridden" })).toBe("ambulatory");
    expect(roomLevel({ care_kind: "bedridden", mobility: "non_ambulatory" })).toBe("bedridden");
    expect(roomLevel({ care_kind: "hospice", mobility: "ambulatory" })).toBe("ambulatory");
    expect(roomLevel({ care_kind: "hospice" })).toBe("");
  });

  it("each room has one three-choice drop down and the house has a waiver drop down", async () => {
    await mount();
    expect(selects(0)).toHaveLength(1);
    expect([...selects(0)[0].options].map((o) => o.textContent)).toEqual(["Not set", "Bedridden", "Ambulatory", "Non-ambulatory"]);
    expect(selects(0)[0].value).toBe("ambulatory");
    expect(selects(1)[0].value).toBe("bedridden");
    expect(container.querySelector('select[aria-label="Hospice waiver"]').value).toBe("yes");
  });

  it("sends the waiver answer and every room's one setting on Save", async () => {
    await mount();
    await pick(selects(0)[0], "non_ambulatory");
    await pick(container.querySelector('select[aria-label="Hospice waiver"]'), "no");
    await clickSave();
    const save = calls.filter((c) => c.name === "home_setup_save_levels");
    expect(save).toHaveLength(1);
    expect(save[0].args.p_hospice_waiver).toBe("no");
    expect(save[0].args.p_room_levels).toEqual({ r1: "non_ambulatory", r2: "bedridden" });
    expect(container.textContent).toContain("Saved.");
  });

  it("before the database change lands, saves with the old call", async () => {
    missingNew = true;
    await mount();
    await clickSave();
    const old = calls.find((c) => c.name === "home_setup_save");
    expect(old.args.p_room_kinds).toEqual({ r2: "bedridden" });
    expect(old.args.p_room_mobility).toEqual({ r1: "ambulatory", r2: "non_ambulatory" });
    expect(container.textContent).toContain("Saved.");
  });

  it("the migration leaves the old saves alone, gates the new one and never guesses the waiver", () => {
    const sql = fs.readFileSync("supabase/migrations/20261230180000_home_setup_room_level_hospice_waiver.sql", "utf8");
    expect(sql).not.toMatch(/drop\s+function/i);
    expect(sql).toMatch(/maintenance_review_scope_ok\(p_facility_id\)/);
    expect(sql).toMatch(/revoke all on function public\.home_setup_save_levels\(uuid, int, int, int, text, jsonb, text\) from public, anon/);
    expect(sql).not.toMatch(/update public\.home_setup\b/i);
  });
});
