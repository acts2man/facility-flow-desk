// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { rpc: async () => ({ data: {
    can_edit: false,
    slots: [{ day_no: 1, meal_type: "breakfast", label: "Oatmeal, berries", recipe_id: "r1" }],
    recipes: [{ id: "r1", name: "Oatmeal", steps: ["Boil water", "Add oats"], video_url: "https://youtu.be/x" }],
  }, error: null }) },
}));
import HomeMenuCycle from "@/components/carehome/HomeMenuCycle";

let container; let root;
beforeEach(() => { container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });
const flush = async () => { for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe("HomeMenuCycle", () => {
  it("shows the menu and a recipe's steps", async () => {
    await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><HomeMenuCycle /></QueryClientProvider>); });
    await flush();
    expect(container.textContent).toContain("Oatmeal, berries");
    const btn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Oatmeal, berries");
    await act(async () => { btn.click(); });
    expect(container.textContent).toContain("Boil water");
    expect(container.textContent).toContain("Watch the video");
  });
});
