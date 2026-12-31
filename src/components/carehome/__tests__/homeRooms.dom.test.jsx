// @vitest-environment jsdom
// Home Setup > Who is in each room: choosing a person previews first (dry run), writes only after Confirm.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const calls = [];
const DATA = {
  can_edit: true,
  rooms: [{ id: "r1", room_number: "1", room_type: "shared_female", beds: [{ id: "b1", label: "A", resident_id: "p1" }, { id: "b2", label: "B", resident_id: null }] }],
  residents: [{ id: "p1", first_name: "Test", last_name: "One", gender: "male", bed_id: "b1" }],
  unplaced: [{ id: "p9", first_name: "Test", last_name: "Nine" }],
};
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: async (name, args) => {
      calls.push({ name, args });
      if (name === "home_room_occupants") return { data: DATA, error: null };
      if (name === "home_room_log") return { data: [], error: null };
      if (name === "home_room_move") return { data: { ok: true, dry_run: args.p_dry_run, kind: "move", resident: "Test One", from: "1 / A", to: "1 / B", warnings: ["Test One would be in a women's room (1 / B)."] }, error: null };
      return { data: null, error: null };
    },
  },
}));
vi.mock("@/lib/AuthContext", () => ({ useReadOnlyMode: () => false }));
import HomeRooms from "@/components/carehome/HomeRooms";

let container; let root;
beforeEach(() => { calls.length = 0; container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });
const flush = async () => { for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe("HomeRooms", () => {
  it("previews with a warning, then writes only after Confirm; lists residents with no room", async () => {
    await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><HomeRooms facilityId="f1" /></QueryClientProvider>); });
    await flush();
    expect(container.textContent).toContain("Test Nine");
    const sel = container.querySelector('select[aria-label="Room 1 B"]');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
      setter.call(sel, "p1");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(container.textContent).toContain("Warning:");
    expect(calls.filter((c) => c.name === "home_room_move").map((c) => c.args.p_dry_run)).toEqual([true]);
    const confirm = [...container.querySelectorAll("button")].find((b) => b.textContent === "Confirm");
    await act(async () => { confirm.click(); });
    await flush();
    expect(calls.filter((c) => c.name === "home_room_move").map((c) => c.args.p_dry_run)).toEqual([true, false]);
  });
});
