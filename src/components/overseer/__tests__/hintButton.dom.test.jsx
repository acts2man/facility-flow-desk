// @vitest-environment jsdom
// The Hint button sits beside Met / Needs attention / Not met and shows the hint whatever the answer.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { AnswerFields } from "../WalkthroughItemRow";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("../PhotoCapture", () => ({ default: () => null }));
vi.mock("../MaintenanceRoutePicker", () => ({ default: () => null }));
vi.mock("../PersonRows", () => ({ default: () => null }));

function mount(item) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => root.render(<AnswerFields item={item} answer={{}} walkthroughId="w" onChange={() => {}} />));
  return el;
}

describe("Hint button", () => {
  it("is visible with no answer, opens and closes the hint", () => {
    const el = mount({ id: 1, looks_like: "A clean mat", check_text: "Look", then_text: "Fix" });
    const b = el.querySelector('[data-testid="hint-button"]');
    expect(b).toBeTruthy();
    expect(el.textContent).not.toContain("A clean mat");
    act(() => b.click());
    expect(el.textContent).toContain("A clean mat");
    act(() => b.click());
    expect(el.textContent).not.toContain("A clean mat");
  });
  it("is absent when the item has no hint text", () => {
    expect(mount({ id: 2 }).querySelector('[data-testid="hint-button"]')).toBeNull();
  });
});
