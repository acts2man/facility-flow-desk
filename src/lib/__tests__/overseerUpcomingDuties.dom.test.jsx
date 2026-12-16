// @vitest-environment jsdom
import React from "react";
import { describe, it, expect } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import UpcomingDutiesSection from "@/components/overseer/UpcomingDutiesSection";

async function mount(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<MemoryRouter>{ui}</MemoryRouter>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  return el;
}

describe("UpcomingDutiesSection", () => {
  it("lists issued duties with their due day and when they can be started", async () => {
    const fetcher = async () => ({ ok: true, items: [
      { duty: "walkthrough", label: "Walkthrough", facility_id: "f1", home_number: "21", home_name: "Elm", week_start: "2026-12-21",
        due_date: "2026-12-21", issued_on: "2026-12-18", usable_from: "2026-12-21", usable_now: false, state: "upcoming" },
      { duty: "scorecard", label: "Scorecards", facility_id: "f1", home_number: "21", home_name: "Elm", week_start: "2026-12-14",
        due_date: "2026-12-18", issued_on: "2026-12-17", usable_from: "2026-12-14", usable_now: true, state: "due_today", parts_done: 0, parts_total: 3 },
    ] });
    const el = await mount(<UpcomingDutiesSection fetcher={fetcher} />);
    expect(el.querySelectorAll("[data-testid=upcoming-duty]")).toHaveLength(2);
    const text = el.textContent;
    expect(text).toContain("Coming up");
    expect(text).toContain("You can start it on Monday, Dec 21.");
    expect(text).toContain("Due today");
    expect(text).toContain("You can do it now (0 of 3 submitted).");
  });
  it("draws nothing when the call fails", async () => {
    const el = await mount(<UpcomingDutiesSection fetcher={async () => { throw new Error("x"); }} />);
    expect(el.querySelector("[data-testid=upcoming-duties]")).toBeNull();
  });
});
