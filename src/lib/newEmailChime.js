// The short chime for a new inbound email.
//
// Synthesised with WebAudio rather than shipped as an .mp3/.wav: no asset to
// add to public/ (a protected path), nothing to 404, no bundle weight, and it
// works offline. Two quick notes, ~0.25s total, deliberately quiet (peak gain
// 0.07) — this fires during the working day.
//
// AUTOPLAY. A browser will not let a page make noise until the person has
// interacted with it, so an AudioContext created before any click starts
// `suspended`. Everything here is wrapped: a blocked chime is simply silent,
// never an error and never a thrown exception inside a Realtime callback. Once
// the user taps or clicks anywhere in the CRM the context resumes and later
// chimes are audible — which is why `installChimePriming` listens for gestures.
//
// WHICH GESTURES COUNT. Chrome on Android does not treat `pointerdown` (or
// `touchstart`) as a user activation that may start audio; it counts the
// RELEASE — `pointerup` / `touchend` / `click` — and `keydown`. Priming only on
// `pointerdown` therefore left the context suspended on a phone, and (because
// the listener was `once`) never tried again. `installChimePriming` listens for
// all of them and detaches only after the context really reports "running".
//
// `resume()` IS ASYNC. It returns a promise and the state flips later, so
// `playChime` awaits it before scheduling notes (checking `state` on the very
// next line, as this file once did, always saw "suspended" and gave up).

let ctx = null;

// How long `playChime` waits for `resume()` before giving up. Chrome leaves the
// promise pending (rather than rejecting) when no gesture has happened yet, and
// a chime that fires seconds after the email arrived would be worse than none.
export const RESUME_WAIT_MS = 400;

// The events that can unlock audio. See "WHICH GESTURES COUNT" above.
export const CHIME_PRIME_EVENTS = ["pointerdown", "pointerup", "touchend", "click", "keydown"];

function audioContext() {
  if (ctx) return ctx;
  try {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  } catch {
    ctx = null;
  }
  return ctx;
}

/**
 * Ask `c` to start and wait (bounded) for the answer. Resolves true only if the
 * context is "running" afterwards; never rejects.
 */
function startContext(c) {
  if (c.state === "running") return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(c.state === "running");
    };
    timer = setTimeout(finish, RESUME_WAIT_MS);
    try {
      Promise.resolve(c.resume()).then(finish, finish);
    } catch {
      finish();
    }
  });
}

/**
 * Called from a user gesture: resumes a context the autoplay policy left
 * suspended. Safe to call repeatedly and before any chime has played. Resolves
 * true once the context is "running", false if it still is not (or there is no
 * audio on this device) — never rejects.
 */
export async function primeChime() {
  try {
    const c = audioContext();
    if (!c) return false;
    return await startContext(c);
  } catch {
    /* no audio on this device/browser */
    return false;
  }
}

/**
 * Listen for the gestures that can unlock audio and prime on each, detaching
 * ONLY once the context has actually reached "running" (a gesture the browser
 * does not accept leaves the listeners in place for the next one). Returns an
 * uninstall function; calling it twice is harmless.
 */
export function installChimePriming(target = globalThis.window) {
  if (!target || typeof target.addEventListener !== "function") return () => {};
  let installed = true;
  const uninstall = () => {
    if (!installed) return;
    installed = false;
    CHIME_PRIME_EVENTS.forEach((type) => {
      try { target.removeEventListener(type, onGesture, true); } catch { /* ignore */ }
    });
  };
  function onGesture() {
    primeChime().then((running) => { if (running) uninstall(); });
  }
  // Capture + passive: observe the gesture without ever delaying or blocking it.
  CHIME_PRIME_EVENTS.forEach((type) => target.addEventListener(type, onGesture, { capture: true, passive: true }));
  return uninstall;
}

/** One note of the chime. */
function note(c, freq, startAt, durationS, peak) {
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, startAt);
  // Short attack, exponential decay — a "ping", not a beep.
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(peak, startAt + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + durationS);
  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(startAt);
  osc.stop(startAt + durationS + 0.02);
}

/**
 * Play the chime. Resolves true if it was actually started, false if audio is
 * unavailable or still blocked — the caller does not need to care, but the
 * return value keeps the "fail silently" behaviour explicit and testable.
 * When the context cannot start it logs ONE console.debug line (no message
 * content) so a silent chime can be diagnosed from a phone's remote console.
 */
export async function playChime() {
  try {
    const c = audioContext();
    if (!c) return false;
    if (!(await startContext(c))) {
      console.debug(`newEmailChime: audio context not running (state=${c.state}); chime skipped`);
      return false;
    }
    const t0 = c.currentTime + 0.01;
    note(c, 880, t0, 0.12, 0.07);          // A5
    note(c, 1174.7, t0 + 0.1, 0.16, 0.055); // D6
    return true;
  } catch {
    return false;
  }
}

/** Play the chime unless the person has muted it; muted touches no audio at all. */
export function playChimeUnlessMuted(muted) {
  return muted ? Promise.resolve(false) : playChime();
}

/** Test seam / teardown: drop the shared context. */
export function resetChime() {
  try {
    ctx?.close?.();
  } catch {
    /* ignore */
  }
  ctx = null;
}
