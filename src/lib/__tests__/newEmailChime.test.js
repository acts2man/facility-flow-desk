import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  playChime, playChimeUnlessMuted, primeChime, installChimePriming, resetChime,
  CHIME_PRIME_EVENTS, RESUME_WAIT_MS,
} from "@/lib/newEmailChime";

// A stand-in for the autoplay policy as Android Chrome applies it: the context
// starts "suspended", and resume() only takes effect after the person RELEASES
// a touch / click (pointerup, touchend, click) or presses a key. A bare
// pointerdown does not unlock it. With no activation yet, resume() stays
// pending, as Chrome does.
//
// This is a fake, not a phone: it proves our code asks at the right moments and
// waits for the answer, not that Chrome on any given handset behaves this way.
const ACTIVATING = ["pointerup", "touchend", "click", "keydown"];

class FakeWindow {
  constructor() {
    this.handlers = new Map();
    this.activated = false;
    this.contexts = [];
  }
  addEventListener(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.handlers.get(type)?.delete(fn);
  }
  listenerCount() {
    let n = 0;
    this.handlers.forEach((set) => { n += set.size; });
    return n;
  }
  /** Fire a gesture: Chrome grants activation first, then handlers run. */
  fire(type) {
    if (ACTIVATING.includes(type)) {
      this.activated = true;
      this.contexts.forEach((c) => c._onActivation());
    }
    [...(this.handlers.get(type) || [])].forEach((fn) => fn({ type }));
  }
}

function installFakeAudio(win, { resumeMode = "pending-until-gesture" } = {}) {
  const created = win.contexts;
  class FakeAudioContext {
    constructor() {
      this.state = "suspended";
      this.currentTime = 0;
      this.destination = {};
      this.oscillators = [];
      this.resumeCalls = 0;
      this._waiters = [];
      created.push(this);
      if (win.activated && resumeMode === "pending-until-gesture") this.state = "running"; // allowed from the start
    }
    resume() {
      this.resumeCalls += 1;
      if (this.state === "running") return Promise.resolve();
      if (resumeMode === "resolves-still-suspended") return Promise.resolve();
      if (win.activated) { this.state = "running"; return Promise.resolve(); }
      return new Promise((resolve) => this._waiters.push(resolve)); // pending, like Chrome
    }
    _onActivation() {
      if (this.state === "suspended" && this._waiters.length) {
        this.state = "running";
        this._waiters.splice(0).forEach((r) => r());
      }
    }
    createOscillator() {
      const osc = {
        type: "", frequency: { setValueAtTime() {} }, started: false,
        connect() {}, start() { osc.started = true; }, stop() {},
      };
      this.oscillators.push(osc);
      return osc;
    }
    createGain() {
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
    }
    close() { return Promise.resolve(); }
  }
  globalThis.AudioContext = FakeAudioContext;
  return created;
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("new-email chime on a browser that needs a release gesture (Android Chrome)", () => {
  let win;
  let debug;

  beforeEach(() => {
    vi.useFakeTimers();
    resetChime();
    win = new FakeWindow();
    debug = vi.spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    resetChime();
    delete globalThis.AudioContext;
    debug.mockRestore();
    vi.useRealTimers();
  });

  it("primes on pointerup, touchend, click and keydown — not only pointerdown", () => {
    installFakeAudio(win);
    installChimePriming(win);
    expect([...win.handlers.keys()].sort()).toEqual([...CHIME_PRIME_EVENTS].sort());
    ["pointerdown", "pointerup", "touchend", "click", "keydown"].forEach((t) =>
      expect(win.handlers.get(t)?.size, t).toBe(1));
  });

  it("a pointerdown alone does not unlock audio and keeps the listeners attached", async () => {
    const ctxs = installFakeAudio(win);
    installChimePriming(win);

    win.fire("pointerdown");
    await vi.advanceTimersByTimeAsync(RESUME_WAIT_MS + 10); // resume() never answered

    expect(ctxs[0].state).toBe("suspended");
    expect(win.listenerCount()).toBe(CHIME_PRIME_EVENTS.length);
  });

  it("after pointerup the context runs, the listeners go away, and the chime plays", async () => {
    const ctxs = installFakeAudio(win);
    installChimePriming(win);

    win.fire("pointerdown");
    await flush();
    expect(win.listenerCount()).toBe(CHIME_PRIME_EVENTS.length);

    win.fire("pointerup");
    await flush();

    expect(ctxs[0].state).toBe("running");
    expect(win.listenerCount()).toBe(0);

    await expect(playChime()).resolves.toBe(true);
    expect(ctxs[0].oscillators).toHaveLength(2);
    expect(ctxs[0].oscillators.every((o) => o.started)).toBe(true);
    expect(debug).not.toHaveBeenCalled();
  });

  it("keeps listening when a gesture resolves resume() but the context is still not running", async () => {
    installFakeAudio(win, { resumeMode: "resolves-still-suspended" });
    installChimePriming(win);

    win.fire("click");
    await flush();

    expect(win.listenerCount()).toBe(CHIME_PRIME_EVENTS.length);
  });

  it("playChime waits for resume() to finish before playing the notes", async () => {
    const ctxs = installFakeAudio(win);
    const pending = playChime(); // created suspended; resume() is pending
    await flush();
    expect(ctxs[0].state).toBe("suspended");
    expect(ctxs[0].oscillators).toHaveLength(0); // nothing scheduled while it waits

    win.fire("pointerup"); // the gesture lands inside the wait window
    await expect(pending).resolves.toBe(true);

    expect(ctxs[0].resumeCalls).toBe(1);
    expect(ctxs[0].oscillators).toHaveLength(2);
    expect(debug).not.toHaveBeenCalled();
  });

  it("returns false and logs exactly one console.debug line when the context cannot start", async () => {
    const ctxs = installFakeAudio(win);
    const result = playChime();
    await vi.advanceTimersByTimeAsync(RESUME_WAIT_MS + 10);

    await expect(result).resolves.toBe(false);
    expect(ctxs[0].oscillators).toHaveLength(0);
    expect(debug).toHaveBeenCalledTimes(1);

    // A gesture arriving AFTER we gave up must not replay the stale chime.
    win.fire("pointerup");
    await flush();
    expect(ctxs[0].oscillators).toHaveLength(0);
  });

  it("returns false (and plays nothing) when resume() resolves but the state stays suspended", async () => {
    const ctxs = installFakeAudio(win, { resumeMode: "resolves-still-suspended" });
    await expect(playChime()).resolves.toBe(false);
    expect(ctxs[0].oscillators).toHaveLength(0);
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it("returns false without throwing when the browser has no AudioContext", async () => {
    delete globalThis.AudioContext;
    await expect(playChime()).resolves.toBe(false);
    await expect(primeChime()).resolves.toBe(false);
  });

  it("does nothing at all when muted: no context, no resume, no notes", async () => {
    const ctxs = installFakeAudio(win);
    win.fire("pointerup"); // even with audio unlocked

    await expect(playChimeUnlessMuted(true)).resolves.toBe(false);

    expect(ctxs).toHaveLength(0);
    expect(debug).not.toHaveBeenCalled();
  });

  it("plays when not muted and audio is unlocked", async () => {
    const ctxs = installFakeAudio(win);
    win.fire("pointerup");
    await expect(playChimeUnlessMuted(false)).resolves.toBe(true);
    expect(ctxs[0].oscillators).toHaveLength(2);
  });

  it("uninstall removes every listener and is safe to call twice", () => {
    installFakeAudio(win);
    const uninstall = installChimePriming(win);
    expect(win.listenerCount()).toBe(CHIME_PRIME_EVENTS.length);
    uninstall();
    uninstall();
    expect(win.listenerCount()).toBe(0);
  });
});

describe("the provider is wired to the new priming and the mute check", () => {
  it("uses installChimePriming and playChimeUnlessMuted, and no longer a once-only pointerdown", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("src/components/communications/NewEmailNotificationsProvider.jsx", "utf8");
    expect(src).toMatch(/installChimePriming\(window\)/);
    expect(src).toMatch(/playChimeUnlessMuted\(mutedRef\.current\)/);
    expect(src).not.toMatch(/once:\s*true/);
  });
});
