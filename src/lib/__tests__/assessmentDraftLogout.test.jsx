// @vitest-environment jsdom
// A signed-out / expired session removes every assessment draft from the device.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";

const h = vi.hoisted(() => ({ listener: null }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: (cb) => { h.listener = cb; return { data: { subscription: { unsubscribe() {} } } }; },
    },
  },
}));
vi.mock("@/api/base44Client", () => ({ base44: { auth: { logout: vi.fn(async () => {}), me: async () => null }, entities: {} } }));

import { AuthProvider } from "@/lib/AuthContext";
import { clearAllDrafts, saveDraft, draftKey, DRAFT_KEY_PREFIX } from "@/lib/assessmentDraft";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe("drafts are removed on logout / session end", () => {
  beforeEach(() => localStorage.clear());

  it("clearAllDrafts removes every draft key and nothing else", () => {
    saveDraft("lead-1", { form: { a: 1 }, step: 1 });
    saveDraft("lead-2", { form: { a: 2 }, step: 2 });
    localStorage.setItem("something-else", "keep");
    clearAllDrafts();
    expect(localStorage.getItem(draftKey("lead-1"))).toBeNull();
    expect(localStorage.getItem(draftKey("lead-2"))).toBeNull();
    expect(Object.keys(localStorage).filter((k) => k.startsWith(DRAFT_KEY_PREFIX))).toEqual([]);
    expect(localStorage.getItem("something-else")).toBe("keep");
  });

  it("a SIGNED_OUT auth event (logout or expired session) deletes the drafts", async () => {
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(<AuthProvider><div /></AuthProvider>); });
    saveDraft("lead-1", { form: { weight_lbs: "150" }, step: 4 });
    saveDraft("lead-2", { form: { weight_lbs: "160" }, step: 2 });
    expect(localStorage.getItem(draftKey("lead-1"))).not.toBeNull();
    await act(async () => { h.listener("SIGNED_OUT", null); });
    expect(localStorage.getItem(draftKey("lead-1"))).toBeNull();
    expect(localStorage.getItem(draftKey("lead-2"))).toBeNull();
    await act(async () => root.unmount());
  });
});
