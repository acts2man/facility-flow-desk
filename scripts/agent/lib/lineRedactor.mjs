// Redact secrets from a stream that arrives in arbitrary chunks.
//
// Pipeline, in this order:
//   1. TERMINAL CODES FIRST. The caller's `redact` function (stripTerminal) is applied to the incoming text before any secret matching, so a
//      key with escape sequences between its characters is contiguous again when it is compared. An escape sequence that is not complete yet
//      (it ends the buffer) is HELD and only stripped once its end arrives; stripping a fragment would print the rest of the sequence as
//      visible characters between two halves of a key. An unterminated sequence is held for at most MAX_ESCAPE characters.
//   2. SECRET MATCHING on the clean text, as whole lines. On an early flush (a line longer than `maxLine`) it holds back the tail that could
//      still be the START of a secret and never cuts through a complete match (even an overlapping one), so a key straddling the flush
//      boundary is still caught.
// Memory is bounded: clean text <= maxLine + one chunk + the longest secret; the held escape tail <= MAX_ESCAPE + one chunk.
const MAX_ESCAPE = 4096;
// A complete terminal sequence, anchored at its ESC (the same families stripTerminal removes: CSI, OSC, DCS/PM/APC/SOS strings, two-character escapes).
const COMPLETE_ESCAPE = /^\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[P^_X][\s\S]*?\u001b\\|[@-OQ-WYZ\\])/;   // (a bare ESC followed by [ ] P X ^ _ is only the START of a longer sequence)

export function lineRedactor({ secrets, write, redact, maxLine = 64 * 1024 }) {
  const list = secrets.filter(Boolean);
  const once = (s) => {   // replace the UNION of all matches, so overlapping secrets leave no tail behind
    const spans = []; for (const k of list) for (let i = s.indexOf(k); i !== -1; i = s.indexOf(k, i + 1)) spans.push([i, i + k.length]);
    if (!spans.length) return s; spans.sort((x, y) => x[0] - y[0]);
    let out = "", pos = 0, [cs, ce] = spans[0];
    for (const [a, b] of spans.slice(1)) { if (a <= ce) ce = Math.max(ce, b); else { out += s.slice(pos, cs) + "[redacted]"; pos = ce; cs = a; ce = b; } }
    return out + s.slice(pos, cs) + "[redacted]" + s.slice(ce);
  };
  const strip = (s) => (redact ? redact(s) : s);
  let raw = "";     // not yet stripped: only ever a trailing, incomplete escape sequence (plus the newest chunk)
  let buf = "";     // stripped, not yet written
  /** Move raw -> buf, except an escape sequence that has started but is not complete (unless it is already longer than MAX_ESCAPE). */
  const intake = (final) => {
    let end = raw.length;
    if (!final) {
      const esc = raw.lastIndexOf("\u001b");
      if (esc !== -1 && raw.length - esc <= MAX_ESCAPE && !COMPLETE_ESCAPE.test(raw.slice(esc))) end = esc;
    }
    buf += strip(raw.slice(0, end)); raw = raw.slice(end);
  };
  const flush = () => {
    const nl = buf.lastIndexOf("\n");
    if (nl !== -1) { write(once(buf.slice(0, nl + 1))); buf = buf.slice(nl + 1); }
    if (buf.length > maxLine) {
      // Hold back everything from the earliest point where a secret could still be CONTINUING (the buffer ends with a prefix of it), then
      // never cut inside a complete match (move to its START: the whole span stays buffered until it can be redacted as a unit).
      let cut = buf.length;
      for (const k of list) for (let p = Math.max(0, buf.length - k.length + 1); p < buf.length; p++) if (k.startsWith(buf.slice(p))) { cut = Math.min(cut, p); break; }
      for (let moved = true; moved;) { moved = false; for (const k of list) for (let i = buf.indexOf(k); i !== -1; i = buf.indexOf(k, i + 1)) if (i < cut && i + k.length > cut) { cut = i; moved = true; } }
      if (cut > 0) { write(once(buf.slice(0, cut))); buf = buf.slice(cut); }
    }
  };
  return {
    push(chunk) { raw += chunk; intake(false); flush(); },
    end() { intake(true); if (buf) { write(once(buf)); buf = ""; } },
  };
}
