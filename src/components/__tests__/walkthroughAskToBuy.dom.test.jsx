// @vitest-environment jsdom
// Recording 394 (Dec 28): from a walkthrough finding an overseer can send a purchase approval with her cost estimate.
// The button only opens the ordinary approval request form (the same Tasks deep link the repair queue uses), prefilled.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { readFileSync } from "node:fs";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

vi.mock("@/lib/overseerPortalApi", () => ({
  photoUrl: async () => ({ ok: false }),
  uploadWalkthroughPhoto: async (walkthroughId) => ({ ok: true, path: `${walkthroughId}/x.jpg` }),
}));

import { PurchaseHomeContext } from "@/components/overseer/PurchaseApprovalButton";
import QuestionCard from "@/components/overseer/walkthroughMap/QuestionCard";
import TickSheet from "@/components/overseer/walkthroughMap/TickSheet";
import { AnswerFields } from "@/components/overseer/WalkthroughItemRow";
import {
  purchaseApprovalHref, showsPurchaseButton, purchaseTitle, purchaseDetails, walkthroughPurchaseSeed, addDaysYmd, PURCHASE_ACCEPTANCE,
} from "@/lib/purchaseApprovalLink";

let root, host;
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });
async function mount(el, home = "21") {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root.render(<PurchaseHomeContext.Provider value={home}>{el}</PurchaseHomeContext.Provider>); });
  for (let i = 0; i < 3; i += 1) await act(async () => { await Promise.resolve(); });
}
const btn = () => (host || document).querySelector('[data-testid="wt-ask-to-buy"]') || document.querySelector('[data-testid="wt-ask-to-buy"]');
const item = { id: "i1", label: "Couch cushions torn", photo_requirement: "required_if_problem" };
const params = (href) => new URL(href, "https://x.test").searchParams;

describe("link rules", () => {
  it("shows only for a problem answer at a real home", () => {
    expect(showsPurchaseButton("needs_attention", "21")).toBe(true);
    expect(showsPurchaseButton("not_met", 5)).toBe(true);
    expect(showsPurchaseButton("met", "21")).toBe(false);
    expect(showsPurchaseButton("na", "21")).toBe(false);
    expect(showsPurchaseButton(undefined, "21")).toBe(false);
    expect(showsPurchaseButton("not_met", null)).toBe(false);
    expect(showsPurchaseButton("not_met", "")).toBe(false);
  });

  it("builds the same deep link the repair queue uses, plus details and from", () => {
    const href = purchaseApprovalHref({ homeNumber: "21", itemLabel: "Couch cushions torn", note: "  two  cushions ", isRepairItem: false });
    expect(href.startsWith("/tasks?")).toBe(true);
    const q = params(href);
    expect(q.get("new")).toBe("1");
    expect(q.get("approval")).toBe("1");
    expect(q.get("category")).toBe("supplies");
    expect(q.get("home")).toBe("21");
    expect(q.get("title")).toBe("Buy for Home #21: Couch cushions torn");
    expect(q.get("details")).toBe("Found on the walkthrough: Couch cushions torn. Note: two cushions Photos are on the walkthrough.");
    expect(q.get("from")).toBe("walkthrough");
    expect(params(purchaseApprovalHref({ homeNumber: 3, itemLabel: "Door", isRepairItem: true })).get("category")).toBe("repair");
  });

  it("caps the title and details at what Tasks reads", () => {
    expect(purchaseTitle("1", "x".repeat(400)).length).toBe(200);
    expect(purchaseDetails({ itemLabel: "a", note: "y".repeat(2000) }).length).toBe(1000);
    expect(purchaseDetails({ itemLabel: "Clothing", person: "Room 2" })).toContain("Clothing (Room 2)");
  });

  it("only a walkthrough link adds description, done-when and a due date", () => {
    expect(walkthroughPurchaseSeed({ from: null, details: "x", todayYmd: "2026-12-31" })).toEqual({});
    expect(walkthroughPurchaseSeed({ from: "walkthrough", details: "found it", todayYmd: "2026-12-31" })).toEqual({
      description: "found it", acceptance_criteria: PURCHASE_ACCEPTANCE, due_date: "2027-01-03",
    });
    expect(addDaysYmd("2027-02-27", 3)).toBe("2027-03-02");
    expect(addDaysYmd("bad", 3)).toBe("");
  });
});

describe("the button on the three answer screens", () => {
  it("QuestionCard: shows on Needs attention, opens a new tab, hidden on Met", async () => {
    await mount(<QuestionCard item={item} answer={{ status: "needs_attention", note: "torn" }} index={1} total={2} walkthroughId="w1" onChange={() => {}} />);
    const a = btn();
    expect(a).toBeTruthy();
    expect(a.getAttribute("target")).toBe("_blank");
    expect(params(a.getAttribute("href")).get("details")).toContain("Note: torn");
    act(() => root.unmount()); host.remove(); root = host = null;
    await mount(<QuestionCard item={item} answer={{ status: "met" }} index={1} total={2} walkthroughId="w1" onChange={() => {}} />);
    expect(btn()).toBeNull();
  });

  it("never shows on the Practice Home (no home in the context)", async () => {
    await mount(<QuestionCard item={item} answer={{ status: "not_met" }} index={1} total={2} walkthroughId="w1" onChange={() => {}} />, null);
    expect(btn()).toBeNull();
  });

  it("TickSheet: shows for a person's problem, names the person, not for Whole home", async () => {
    await mount(<TickSheet who="Room 2" item={item} answer={{ status: "not_met" }} walkthroughId="w1" resident onPatch={() => {}} onClose={() => {}} />);
    expect(params(btn().getAttribute("href")).get("details")).toContain("(Room 2)");
    act(() => root.unmount()); host.remove(); root = host = null;
    await mount(<TickSheet who="Whole home" item={item} answer={{ status: "not_met" }} walkthroughId="w1" onPatch={() => {}} onClose={() => {}} />);
    expect(params(btn().getAttribute("href")).get("details")).not.toContain("Whole home");
  });

  it("AnswerFields (plain checklist): shows on Not met, not while disabled", async () => {
    await mount(<AnswerFields item={item} answer={{ status: "not_met" }} walkthroughId="w1" onChange={() => {}} />);
    expect(btn()).toBeTruthy();
    act(() => root.unmount()); host.remove(); root = host = null;
    await mount(<AnswerFields item={item} answer={{ status: "not_met" }} walkthroughId="w1" onChange={() => {}} disabled />);
    expect(btn()).toBeNull();
  });
});

describe("Tasks reads the link and clears it", () => {
  const src = readFileSync("src/pages/Tasks.jsx", "utf8");
  it("passes details and from to the seed and strips both from the address", () => {
    expect(src).toContain('walkthroughPurchaseSeed({ from: searchParams.get("from"), details: searchParams.get("details")');
    expect(src).toContain('next.delete("details");');
    expect(src).toContain('next.delete("from");');
    expect(src).toContain("...urlHandoff.walkthrough,");
  });
  it("both walkthrough screens give the home, and the Practice Home gives none", () => {
    for (const f of ["src/components/overseer/visit/GuidedVisit.jsx", "src/components/overseer/WalkthroughForm.jsx"]) {
      const s = readFileSync(f, "utf8");
      expect(s).toContain("<PurchaseHomeContext.Provider value={purchaseHome}>");
      expect(s).toContain("const purchaseHome = !isPractice && careHome?.home_number != null");
    }
  });
});
