// @vitest-environment jsdom
// Real mount + typing for the Staff / Contractor picker.
// Not covered: pixel scrolling (jsdom has no layout) and the live Dialog focus trap.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import StaffPicker from "@/components/common/StaffPicker";
import { filterStaff, normalizeQuery, staffSubtitle } from "@/lib/staffPickerMatch";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mk = (id, first, last, extra = {}) => ({ id, first_name: first, last_name: last, status: "active", ...extra });
const STAFF = [
  mk("s1", "Maria", "Lopez", { role: "caregiver", payout_llc_override: "LLC-0003" }),
  mk("s2", "Marcus", "Reed"),
  mk("s3", "Tamara", "Young", { full_name: "Tamara  Young" }),
  mk("s4", "Maria", "Lopez", { role: "home_director" }),
  mk("s5", "Zed", "Inactive", { status: "inactive" }),
  mk("s6", "Ann", "Smith"),
];

let container; let root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

function mount(props = {}) {
  const onChange = props.onChange || vi.fn();
  act(() => { root.render(React.createElement(StaffPicker, { value: "", staff: STAFF, ...props, onChange })); });
  return { onChange };
}
const trigger = () => container.querySelector('button[aria-haspopup="listbox"]');
const openIt = () => act(() => { trigger().dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const input = () => container.querySelector("input");
const options = () => Array.from(container.querySelectorAll('[role="option"]'));
const names = () => options().map((o) => o.querySelector("span span").textContent.trim());
function type(text) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  act(() => { setter.call(input(), text); input().dispatchEvent(new Event("input", { bubbles: true })); });
}
const key = (k) => act(() => { input().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });

describe("filterStaff (pure)", () => {
  it("matches any part, case-insensitive, ignoring extra spaces", () => {
    expect(filterStaff(STAFF, "mar").map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4"]);
    expect(filterStaff(STAFF, "  SMITH   ann ").map((s) => s.id)).toEqual(["s6"]);
    expect(filterStaff(STAFF, "").length).toBe(STAFF.length);
    expect(normalizeQuery("  A   B ")).toBe("a b");
  });
  it("subtitle is empty when nothing useful is loaded", () => {
    expect(staffSubtitle(mk("x", "A", "B"))).toBe("");
    expect(staffSubtitle(STAFF[0])).toContain("LLC-0003");
  });
});

describe("StaffPicker", () => {
  it("opens with the search box focused and lists only active people (plus None)", () => {
    mount(); openIt();
    expect(document.activeElement).toBe(input());
    const n = names();
    expect(n[0]).toBe("None");
    expect(n).not.toContain("Zed Inactive");
    expect(n.length).toBe(1 + 5);
  });

  it("typing 'mar' finds Maria, Marcus and Tamara; second line shows loaded detail", () => {
    mount(); openIt(); type("mar");
    expect(names()).toEqual(["Maria Lopez", "Maria Lopez", "Marcus Reed", "Tamara Young"]);
    const subs = options().map((o) => o.textContent);
    expect(subs[0]).toContain("LLC-0003");
  });

  it("shows No match and Enter selects nothing", () => {
    const { onChange } = mount(); openIt(); type("qqqq");
    expect(container.textContent).toContain("No match");
    key("Enter");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("arrows move and Enter saves the SAME staff id", () => {
    const { onChange } = mount(); openIt(); type("mar");
    key("ArrowDown"); key("ArrowDown"); key("Enter");
    expect(onChange).toHaveBeenCalledWith("s2");
  });

  it("clicking a similar-named person picks that exact id", () => {
    const { onChange } = mount(); openIt(); type("lopez");
    act(() => { options()[1].dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(onChange).toHaveBeenCalledWith("s4");
  });

  it("None clears with null", () => {
    const { onChange } = mount({ value: "s1" }); openIt();
    act(() => { options()[0].dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("Esc closes without changing anything and does not bubble to a Dialog", () => {
    const { onChange } = mount({ value: "s1" }); openIt(); type("mar");
    const outer = vi.fn();
    document.body.addEventListener("keydown", outer);
    key("Escape");
    expect(onChange).not.toHaveBeenCalled();
    expect(input()).toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });

  it("an inactive person already saved still shows by name on the trigger", () => {
    mount({ value: "s5" });
    expect(trigger().textContent).toContain("Zed Inactive");
  });
});
