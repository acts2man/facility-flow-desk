// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import StaffPicker from "@/components/common/StaffPicker";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const STAFF = [
  { id: "a", first_name: "Maria", last_name: "Lopez", status: "active" },
  { id: "d", first_name: "Masau", last_name: "Magitilailai", status: "inactive" },
];

let host; let root;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

function render(props) { act(() => root.render(<StaffPicker staff={STAFF} {...props} />)); }
function type(text) {
  const input = host.querySelector("input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  act(() => { setter.call(input, text); input.dispatchEvent(new Event("input", { bubbles: true })); });
}
function key(k) { act(() => { host.querySelector("input").dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); }); }

describe("StaffPicker", () => {
  it("finds an inactive worker by typing and saves the same id", () => {
    const onChange = vi.fn();
    render({ value: null, onChange });
    act(() => host.querySelector("button").click());
    type("magit");
    const opts = [...host.querySelectorAll('[role="option"]')];
    expect(opts).toHaveLength(1);
    expect(opts[0].textContent).toContain("Inactive");
    key("Enter");
    expect(onChange).toHaveBeenCalledWith("d");
  });

  it("None clears the worker", () => {
    const onChange = vi.fn();
    render({ value: "a", onChange });
    expect(host.querySelector("button").textContent).toContain("Lopez, Maria");
    act(() => host.querySelector("button").click());
    const none = [...host.querySelectorAll('[role="option"]')].find((b) => b.textContent.includes("None"));
    act(() => none.click());
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("Esc closes without a change, and no match says so", () => {
    const onChange = vi.fn();
    render({ value: null, onChange });
    act(() => host.querySelector("button").click());
    type("zzz");
    expect(host.textContent).toContain("No match");
    key("Escape");
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows an inactive selection on the closed box", () => {
    render({ value: "d", onChange: () => {} });
    expect(host.querySelector("button").textContent).toContain("(Inactive)");
  });
});
