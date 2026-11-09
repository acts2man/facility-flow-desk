import { describe, it, expect } from "vitest";
import { readContactPanelOpen, writeContactPanelOpen, contactPanelKey } from "../contactPanelPref";

function memStore() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) };
}
const throwing = {
  getItem() { throw new Error("blocked"); },
  setItem() { throw new Error("blocked"); },
};

describe("contactPanelPref", () => {
  it("defaults to open", () => {
    expect(readContactPanelOpen("u1", memStore())).toBe(true);
  });
  it("remembers collapsed and re-opened, per user", () => {
    const s = memStore();
    writeContactPanelOpen("u1", false, s);
    expect(readContactPanelOpen("u1", s)).toBe(false);
    expect(readContactPanelOpen("u2", s)).toBe(true);
    writeContactPanelOpen("u1", true, s);
    expect(readContactPanelOpen("u1", s)).toBe(true);
  });
  it("does nothing without a user id", () => {
    const s = memStore();
    expect(contactPanelKey(null)).toBeNull();
    writeContactPanelOpen(null, false, s);
    expect(readContactPanelOpen(null, s)).toBe(true);
  });
  it("never throws when storage is blocked", () => {
    expect(readContactPanelOpen("u1", throwing)).toBe(true);
    expect(() => writeContactPanelOpen("u1", false, throwing)).not.toThrow();
  });
});
