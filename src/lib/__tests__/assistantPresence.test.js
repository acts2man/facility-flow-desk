import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  BUBBLE,
  OPEN,
  DOCKED,
  PRESENCE_STATES,
  STORAGE_KEY,
  INITIAL_PRESENCE,
  presenceFromStored,
  nextPresence,
  loadPresence,
  savePresence,
} from "../assistantPresence";

const ROOT = path.resolve(__dirname, "../..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function fakeStorage(initial = {}) {
  const map = { ...initial };
  return {
    getItem: (k) => (k in map ? map[k] : null),
    setItem: (k, v) => {
      map[k] = String(v);
    },
    read: () => map,
  };
}

const throwingStorage = {
  getItem() {
    throw new Error("blocked");
  },
  setItem() {
    throw new Error("blocked");
  },
};

describe("assistant presence: the three states", () => {
  it("has exactly three states and they are distinct", () => {
    expect(PRESENCE_STATES).toEqual([BUBBLE, OPEN, DOCKED]);
    expect(new Set(PRESENCE_STATES).size).toBe(3);
  });

  it("a brand-new visitor sees the bubble, not an open panel", () => {
    expect(INITIAL_PRESENCE).toBe(BUBBLE);
    expect(INITIAL_PRESENCE).not.toBe(OPEN);
  });
});

describe("presenceFromStored", () => {
  it("nothing stored → the first-visit bubble", () => {
    expect(presenceFromStored(null)).toBe(BUBBLE);
    expect(presenceFromStored(undefined)).toBe(BUBBLE);
    expect(presenceFromStored("")).toBe(BUBBLE);
  });

  it("an unknown value → the first-visit bubble, never a crash", () => {
    expect(presenceFromStored("sideways")).toBe(BUBBLE);
    expect(presenceFromStored("{}")).toBe(BUBBLE);
  });

  it("a stored bubble stays the bubble", () => {
    expect(presenceFromStored(BUBBLE)).toBe(BUBBLE);
  });

  it("docked restores as docked", () => {
    expect(presenceFromStored(DOCKED)).toBe(DOCKED);
  });

  it("a reload NEVER reinstates an open panel over the page", () => {
    // The whole complaint was "it shouldn't just pop up and stay on the
    // screen like that" - restoring OPEN would recreate it on every reload.
    expect(presenceFromStored(OPEN)).toBe(DOCKED);
    expect(presenceFromStored(OPEN)).not.toBe(OPEN);
  });
});

describe("nextPresence", () => {
  it("opens from the bubble and from the edge tab", () => {
    expect(nextPresence(BUBBLE, "open")).toBe(OPEN);
    expect(nextPresence(DOCKED, "open")).toBe(OPEN);
    expect(nextPresence(OPEN, "open")).toBe(OPEN);
  });

  it("closing the panel parks it on the right edge, it is not removed", () => {
    expect(nextPresence(OPEN, "close")).toBe(DOCKED);
  });

  it("X-ing the bubble parks it on the right edge too", () => {
    expect(nextPresence(BUBBLE, "dismiss")).toBe(DOCKED);
  });

  it("dismissal is STICKY: nothing ever returns to the bubble", () => {
    for (const from of PRESENCE_STATES) {
      for (const action of ["open", "close", "dismiss", "nonsense"]) {
        const to = nextPresence(from, action);
        if (from !== BUBBLE) expect(to).not.toBe(BUBBLE);
      }
    }
  });

  it("an unknown action changes nothing", () => {
    for (const from of PRESENCE_STATES) {
      expect(nextPresence(from, "wiggle")).toBe(from);
      expect(nextPresence(from, undefined)).toBe(from);
    }
  });

  it("every transition lands on a real state", () => {
    for (const from of PRESENCE_STATES) {
      for (const action of ["open", "close", "dismiss"]) {
        expect(PRESENCE_STATES).toContain(nextPresence(from, action));
      }
    }
  });
});

describe("loadPresence / savePresence never throw", () => {
  it("reads what was saved", () => {
    const s = fakeStorage();
    expect(savePresence(s, DOCKED)).toBe(true);
    expect(s.read()[STORAGE_KEY]).toBe(DOCKED);
    expect(loadPresence(s)).toBe(DOCKED);
  });

  it("blocked storage (private window, cleared site data) falls back quietly", () => {
    expect(loadPresence(throwingStorage)).toBe(BUBBLE);
    expect(savePresence(throwingStorage, DOCKED)).toBe(false);
  });

  it("no storage at all (server render) falls back quietly", () => {
    expect(loadPresence(null)).toBe(BUBBLE);
    expect(loadPresence(undefined)).toBe(BUBBLE);
    expect(savePresence(null, DOCKED)).toBe(true);
  });
});

describe("the call sites that produced the complaint", () => {
  it("AskAILauncher no longer force-opens the panel in an effect", () => {
    const src = read("src/components/support/AskAILauncher.jsx");
    expect(src).not.toMatch(/useEffect\s*\(\s*\(\s*\)\s*=>\s*\{?\s*open\(\)/);
    expect(src).not.toMatch(/\buseEffect\b/);
  });

  it("the context exposes presence and dismiss, and still exposes isOpen/open/close", () => {
    const src = read("src/components/assistant/AssistantContext.jsx");
    for (const key of ["presence", "isOpen", "open", "close", "dismiss", "toggle"]) {
      expect(src).toMatch(new RegExp(`^\\s*${key},`, "m"));
    }
    // isOpen is derived from presence, not a separate boolean that could drift.
    expect(src).toMatch(/const isOpen = presence === OPEN;/);
    expect(src).not.toMatch(/useState\(false\);[\s\S]{0,40}isOpen/);
  });

  it("the open panel hovers at the bottom right instead of filling the screen height", () => {
    const src = read("src/components/assistant/DockedAssistant.jsx");
    expect(src).toContain("sm:bottom-4");
    expect(src).toContain("sm:right-4");
    // The old full-height drawer pinned top-0 bottom-0.
    expect(src).not.toContain("top-0 bottom-0");
  });

  it("the bubble asks a question and can be hidden", () => {
    const src = read("src/components/assistant/DockedAssistant.jsx");
    expect(src).toContain("Have a question?");
    expect(src).toContain("onClick={dismiss}");
    expect(src).toContain("presence === BUBBLE");
  });
});
