import { describe, it, expect } from "vitest";
import { SUPABASE_URL } from "@/lib/supabaseConfig";

describe("tests cannot reach the live Supabase project", () => {
  it("refuses a request to the live host before it leaves the machine", async () => {
    await expect(fetch(`${SUPABASE_URL}/rest/v1/rpc/home_setup_read`, { method: "POST" })).rejects.toThrow(/live Supabase project/);
  });
  it("refuses it through the real client too", async () => {
    const { supabase } = await import("@/lib/supabaseClient");
    const { error } = await supabase.rpc("home_setup_read", { p_facility_id: "r1" });
    expect(String(error?.message || error)).toMatch(/live Supabase project/);
  });
  it("a test's own fetch stub still wins", async () => {
    const orig = globalThis.fetch;
    globalThis.fetch = async () => new Response("ok");
    try {
      expect(await (await fetch(`${SUPABASE_URL}/x`)).text()).toBe("ok");
    } finally {
      globalThis.fetch = orig;
    }
  });
});
