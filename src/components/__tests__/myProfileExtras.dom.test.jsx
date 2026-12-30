// @vitest-environment jsdom
import React from "react";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import { describe, it, expect, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/myProfileApi", () => ({
  fetchMyProfileExtras: vi.fn(async () => ({
    linked: true,
    start_date: { confirmed_on: null, proposed_on: "2025-03-01", waiting: true },
    days_off: { year: 2026, per_year: 10, used: 4, planned: 2, left: 6, over: 0, make_up_deadline: null },
    unavailability: { route: "calendar", upcoming: [{ id: "b1", starts_on: "2027-01-05", ends_on: "2027-01-06", reason: "sick" }] },
    trainings: [{ date: "2026-11-02", kind: "onboarding", title: "Orientation", hours: 2 }],
  })),
  proposeStartDate: vi.fn(), reportUnavailable: vi.fn(), cancelUnavailable: vi.fn(),
}));

import MyProfileExtras from "@/components/profile/MyProfileExtras";

describe("My Profile part 2 cards", () => {
  it("shows start date waiting, days off with the undecided make-up rule, unavailability and trainings", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => { root.render(<QueryClientProvider client={qc}><MyProfileExtras disabled={false} /></QueryClientProvider>); });
    for (let i = 0; i < 20 && !el.textContent.includes("waiting for the office"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const t = el.textContent;
    expect(t).toMatch(/waiting for the office to confirm/);
    expect(t).toMatch(/of 10 agreed days left/);
    expect(t).toMatch(/has not been set yet/);
    expect(t).toMatch(/Planned later this year: 2/);
    expect(t).toMatch(/Only you and leadership see the reason/);
    expect([...el.querySelectorAll("button")].some((b) => b.textContent === "Report unavailability")).toBe(true);
    expect(t).toContain("Jan 5 to Jan 6");
    expect(t).toContain("Orientation");
    expect(t).not.toMatch(/time off/i);
    act(() => root.unmount());
  });
});
