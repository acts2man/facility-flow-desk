import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { readComposeExpanded, writeComposeExpanded } from "../composeWindowSize";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const modal = read("../../components/communications/ComposeEmailModal.jsx");
const thread = read("../../components/communications/composer/ThreadComposer.jsx");

// Returns the opening tag (attributes) of the element carrying the editor class.
function editorTag(src) {
  const i = src.indexOf('className="composer-editor-light"');
  const start = src.lastIndexOf("<div", i);
  return src.slice(start, src.indexOf("/>", i)).replace(/\/\/[^\n]*/g, "");
}

describe("New Email window: no backdrop close", () => {
  it("the backdrop has no click/mouse handler that closes the window", () => {
    expect(modal).not.toMatch(/e\.target === e\.currentTarget/);
    // the only mouse handler is the title-bar drag-to-move (it never closes)
    expect(modal.replace(/onMouseDown=\{startDrag\}/, "")).not.toMatch(/onMouseDown=|onMouseUp=|onPointerDown=|onPointerUp=/);
    // the only handleClose callers are the X and Cancel buttons
    const calls = modal.match(/onClick=\{handleClose\}/g) || [];
    expect(calls.length).toBe(2);
    expect(modal).not.toMatch(/key\s*===?\s*["']Escape/);
  });
});

describe("editor containers never carry an inline color (Backspace-join bug)", () => {
  // Chrome copies the editor's own inline color into a <span> when two lines
  // are joined, so a theme variable there lands in the saved/sent HTML.
  for (const [name, src] of [["ComposeEmailModal", modal], ["ThreadComposer", thread]]) {
    it(`${name} editor has no inline color / var(--)`, () => {
      const tag = editorTag(src);
      expect(tag).toContain("contentEditable");
      expect(tag).not.toMatch(/\bcolor\s*:/);
      expect(tag).not.toMatch(/var\(--/);
    });
  }
});

describe("expand toggle storage", () => {
  const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
  it("defaults to not expanded and remembers per user", () => {
    const s = mem();
    expect(readComposeExpanded("u1", s)).toBe(false);
    writeComposeExpanded("u1", true, s);
    expect(readComposeExpanded("u1", s)).toBe(true);
    expect(readComposeExpanded("u2", s)).toBe(false);
    writeComposeExpanded("u1", false, s);
    expect(readComposeExpanded("u1", s)).toBe(false);
  });
  it("never throws when storage is blocked", () => {
    const bad = { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); }, removeItem() { throw new Error("x"); } };
    expect(readComposeExpanded("u1", bad)).toBe(false);
    expect(() => writeComposeExpanded("u1", true, bad)).not.toThrow();
  });
});
