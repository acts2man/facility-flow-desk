// @vitest-environment jsdom
// BUILD 4 (client): a started draft says "Finish it" and is not the same as never started; a home carried over from the last work day
// goes to the top and says so. The database decides which homes are carried (migration 20261212161500); see overseerWalkthroughMigrations.test.js.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import {
  walkthroughAction, walkthroughStatusLabel, carriedOverLabel, orderHomes, isCarriedOver, START_LABEL, FINISH_LABEL,
} from "@/lib/overseerTodayList";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

const TODAY = vi.hoisted(() => ({ value: null }));
vi.mock("@/lib/overseerPortalApi", () => ({ overseerToday: async () => TODAY.value }));
vi.mock("@/components/overseer/TodayRhythmSection", () => ({ default: () => null }));
vi.mock("@/components/overseer/WalkthroughEntry", () => ({ default: () => null }));

import OverseerToday from "@/components/overseer/OverseerToday";

const home = (n, status, extra = {}) => ({ facility_id: `f${n}`, home_number: String(n), name: `Home ${n}`, walkthrough: { status }, open_tasks: 0, overdue_tasks: 0, ...extra });

describe("pure helpers", () => {
  it("a draft says Finish it, none says Start, submitted has no button", () => {
    expect(walkthroughAction(home(1, "none"))).toBe(START_LABEL);
    expect(walkthroughAction(home(1, "draft"))).toBe(FINISH_LABEL);
    expect(FINISH_LABEL).toBe("Finish it");
    expect(walkthroughAction(home(1, "submitted"))).toBeNull();
    expect(walkthroughAction({})).toBe(START_LABEL);
  });
  it("a started draft reads differently from never started", () => {
    expect(walkthroughStatusLabel(home(1, "none"))).toBe("Not started");
    expect(walkthroughStatusLabel(home(1, "draft"))).toBe("Started, not finished");
    expect(walkthroughStatusLabel(home(1, "draft"))).not.toBe(walkthroughStatusLabel(home(1, "none")));
  });
  it("carried homes come first and every other home keeps the order it was given; the label names the weekday", () => {
    const list = [home(4, "none"), home(2, "submitted"), home(9, "draft", { carried_over: true, carried_from: "2026-12-14" }), home(7, "none", { carried_over: true, carried_from: "2026-12-14" })];
    expect(orderHomes(list).map((h) => h.home_number)).toEqual(["9", "7", "4", "2"]);
    expect(carriedOverLabel(list[2])).toBe("Carried over from Monday");
    expect(carriedOverLabel({ carried_over: true, carried_from: "2026-12-22" })).toBe("Carried over from Tuesday");
    expect(carriedOverLabel({ carried_over: true })).toBe("Carried over from the last work day");
    expect(carriedOverLabel(home(1, "none"))).toBe("");
    expect(isCarriedOver({ carried_over: "true" })).toBe(false); // only a real true
  });
});

describe("desktop Today screen", () => {
  let host, root;
  afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); root = host = null; });
  it("shows Finish it for a draft, Start for none, nothing for submitted, and the carried home first with its label", async () => {
    TODAY.value = { ok: true, homes: [home(2, "submitted"), home(4, "none"), home(9, "draft", { carried_over: true, carried_from: "2026-12-14" })], tasks: [] };
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root.render(<OverseerToday />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const rows = [...host.querySelectorAll('[data-testid="overseer-home-row"]')];
    expect(rows.map((r) => r.textContent.match(/#(\d+)/)[1])).toEqual(["9", "2", "4"]);
    expect(rows[0].getAttribute("data-carried")).toBe("true");
    expect(rows[0].textContent).toContain("Carried over from Monday");
    expect(rows[0].textContent).toContain("Started, not finished");
    expect([...rows[0].querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Finish it"]);
    expect(rows[1].querySelectorAll("button").length).toBe(0); // submitted
    expect([...rows[2].querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Start this week's walkthrough"]);
    expect(rows[2].getAttribute("data-carried")).toBe("false");
  });
});

describe("phone Today screen (source)", () => {
  const src = fs.readFileSync("src/components/mobile/overseer/MobileOverseerToday.jsx", "utf8");
  it("uses the same helper: order, label, Finish it", () => {
    expect(src).toMatch(/orderHomes\(homes\)/);
    expect(src).toMatch(/carriedOverLabel\(h\)/);
    expect(src).toMatch(/walkthroughAction\(h\)/);
    expect(src).not.toMatch(/Start this week's walkthrough/); // the words live in the helper only
  });
});
