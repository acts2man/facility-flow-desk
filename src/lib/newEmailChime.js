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
// the user clicks anywhere in the CRM the context resumes and later chimes are
// audible — which is why `primeChime` is wired to the first pointer/key event.

let ctx = null;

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
 * Called on the first user gesture: resumes a context the autoplay policy left
 * suspended. Safe to call repeatedly and before any chime has played.
 */
export function primeChime() {
  try {
    const c = audioContext();
    if (c && c.state === "suspended") c.resume().catch(() => {});
  } catch {
    /* no audio on this device/browser */
  }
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
 * Play the chime. Returns true if it was actually started, false if audio is
 * unavailable or still blocked — the caller does not need to care, but the
 * return value keeps the "fail silently" behaviour explicit and testable.
 */
export function playChime() {
  try {
    const c = audioContext();
    if (!c) return false;
    if (c.state === "suspended") {
      // Ask once; if the gesture requirement is not met yet this stays
      // suspended and we simply make no sound this time.
      c.resume().catch(() => {});
      if (c.state === "suspended") return false;
    }
    const t0 = c.currentTime + 0.01;
    note(c, 880, t0, 0.12, 0.07);          // A5
    note(c, 1174.7, t0 + 0.1, 0.16, 0.055); // D6
    return true;
  } catch {
    return false;
  }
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
