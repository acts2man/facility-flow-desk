// @vitest-environment jsdom
// Home setup: Ambulatory / Non-ambulatory per bedroom (owner decision 2026-12-18). Mounts the real HomeSetupTab and records
// what Save sends. A bedridden room is always non-ambulatory; before the database change lands the screen falls back to the
// six-argument save so nothing else is lost.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import fs from "node:fs";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const calls = [];
let missingSeven = false;
const SETUP = {
  bathrooms: 2, living_rooms: 1, staff_rooms: 1, other_notes: null,
  rooms: [
    { id: "r1", room_number: "1", room_type: "private", capacity: 1, care_kind: null, mobility: "ambulatory" },
    { id: "r2", room_number: "2", room_type: "shared_female", capacity: 2, care_kind: null, mobility: null },
  ],
};
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: async (name, args) => {
      calls.push({ name, args });
      if (name === "home_setup_read") return { data: SETUP, error: null };
      if (missingSeven && "p_room_mobility" in args) return { data: null, error: { code: "PGRST202" } };
      return { data: { ok: true }, error: null };
    },
  },
}));

import HomeSetupTab, { roomMobility } from "@/components/carehome/HomeSetupTab";

let container; let root;
beforeEach(() => { calls.length = 0; missingSeven = false; container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); });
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

describe("Home setup ambulatory option", () => {
  it("roomMobility: bedridden is always non-ambulatory, otherwise the pick", () => {
    expect(roomMobility("bedridden", "ambulatory")).toBe("non_ambulatory");
    expect(roomMobility("hospice", "ambulatory")).toBe("ambulatory");
    expect(roomMobility("", null)).toBe("");
  });

  it("shows the saved value and sends every room's pick on Save", async () => {
    await mount();
    expect(selects(0)[1].value).toBe("ambulatory");
    expect(selects(1)[1].value).toBe("");
    await pick(selects(1)[1], "non_ambulatory");
    await clickSave();
    const save = calls.filter((c) => c.name === "home_setup_save");
    expect(save).toHaveLength(1);
    expect(save[0].args.p_room_mobility).toEqual({ r1: "ambulatory", r2: "non_ambulatory" });
    expect(container.textContent).toContain("Saved.");
  });

  it("picking Bedridden locks the room to Non-ambulatory", async () => {
    await mount();
    await pick(selects(0)[0], "bedridden");
    expect(selects(0)[1].value).toBe("non_ambulatory");
    expect(selects(0)[1].disabled).toBe(true);
    await clickSave();
    const save = calls.find((c) => c.name === "home_setup_save");
    expect(save.args.p_room_kinds).toEqual({ r1: "bedridden" });
    expect(save.args.p_room_mobility.r1).toBe("non_ambulatory");
  });

  it("before the database change lands, saves everything else with the old call", async () => {
    missingSeven = true;
    await mount();
    await clickSave();
    const save = calls.filter((c) => c.name === "home_setup_save");
    expect(save).toHaveLength(2);
    expect("p_room_mobility" in save[1].args).toBe(false);
    expect(container.textContent).toContain("Saved.");
  });

  it("the migration keeps the six-argument save and gates the new one like the old one", () => {
    const sql = fs.readFileSync("supabase/migrations/20261218140500_home_setup_room_mobility.sql", "utf8");
    expect(sql).not.toMatch(/drop\s+function/i);
    expect(sql).toMatch(/maintenance_review_scope_ok\(p_facility_id\)/);
    expect(sql).toMatch(/revoke all on function public\.home_setup_save\(uuid, int, int, int, jsonb, text, jsonb\) from public, anon/);
    expect(sql).toMatch(/when r\.care_kind = 'bedridden' then 'non_ambulatory'/);
  });
});
