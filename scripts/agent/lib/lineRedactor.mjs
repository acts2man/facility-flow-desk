// Redact secrets from a stream that arrives in arbitrary chunks (child stderr, in arbitrary Buffer-sized pieces).
//
// 1. TERMINAL CODES FIRST. The caller's `redact` function (stripTerminal) is applied to incoming text before any secret matching, so a key
//    with escape sequences between its characters is contiguous again when it is compared. A sequence that has STARTED but is not complete
//    at the end of the buffer (CSI, OSC, DCS/PM/APC/SOS, or a lone ESC) is held, found by a small scanner that mirrors what stripTerminal
//    removes (a DCS-family body may contain ESC and ends only at ESC \). Anything else is released at once. An unterminated sequence is held
//    for at most MAX_ESCAPE characters, after which it is stripped as it stands.
// 2. SECRETS ARE MATCHED BY WINDOWS, not only as a whole: every WINDOW-character run of a secret is redacted, and overlapping/adjacent hits
//    are merged. A key that is cut, partly eaten by an escape sequence, or has a stray character inserted in the middle still has all of its
//    long pieces redacted (at most WINDOW-1 characters next to each break can remain). A whole key is just a chain of overlapping windows.
// 3. EARLY FLUSH. A line longer than `maxLine` is flushed early, but the tail that could still be the START of a window is held, and a flush
//    never cuts through a hit (the cut moves to the start of the merged span). If a single hit span itself outgrows the buffer (an endless
//    run of key text) it is flushed as one marker and the characters kept back are remembered as ALREADY INSIDE that hit (`cov`), so the
//    windows that straddle the cut are still redacted. Memory stays bounded: clean text <= max(2*maxLine, 2*longest secret + 64) + a flush gap
//    + one chunk; held escape <= MAX_ESCAPE + one chunk. Early-flush decisions are rate limited (every `gap` characters) so tiny reads stay linear.
// 4. INVISIBLE CHARACTERS that stripTerminal keeps (CR, soft hyphen, zero-width space/joiners, word joiner, BOM) are removed before matching,
//    so they cannot be used to break a key into pieces shorter than a window.
const MAX_ESCAPE = 4096;
const WINDOW = 12;
const ST = "\u001b\\";

/** Index of the start of an escape sequence that begins in `raw` and is not complete by its end, or -1. */
function unfinishedEscape(raw) {
  const n = raw.length;
  for (let i = raw.indexOf("\u001b"); i !== -1;) {
    const c = raw[i + 1]; let end;
    if (c === undefined) return i;
    if (c === "[") {   // CSI: parameter bytes 0-?, intermediate bytes space-/, one final byte @-~
      let j = i + 2; while (j < n && raw[j] >= "0" && raw[j] <= "?") j++; while (j < n && raw[j] >= " " && raw[j] <= "/") j++;
      if (j >= n) return i; end = raw[j] >= "@" && raw[j] <= "~" ? j + 1 : i + 1;
    } else if (c === "]") {   // OSC: body up to BEL, ESC \ or another ESC
      let j = i + 2; while (j < n && raw[j] !== "\u0007" && raw[j] !== "\u001b") j++;
      if (j >= n) return i;
      if (raw[j] === "\u0007") end = j + 1; else { if (j + 1 >= n) return i; end = raw[j + 1] === "\\" ? j + 2 : j; }
    } else if (c === "P" || c === "^" || c === "_" || c === "X") {   // DCS / PM / APC / SOS: body (may contain ESC) up to ESC \
      const st = raw.indexOf(ST, i + 2); if (st === -1) return i; end = st + 2;
    } else if (c === "\u001b") end = i + 1;   // ESC ESC: the first one is dropped on its own; the second may start a longer sequence
    else end = i + 2;   // two-character escape, or an ESC stripTerminal drops on its own
    i = raw.indexOf("\u001b", end);
  }
  return -1;
}

const INVISIBLE = /[\u00ad\u200b-\u200f\u2060\ufeff\r]/g;

export function lineRedactor({ secrets, write, redact, maxLine = 64 * 1024 }) {
  const list = secrets.filter(Boolean);
  const wins = new Set(), prefixes = new Set(), lens = new Set();
  for (const k of list) { const w = Math.min(WINDOW, k.length); lens.add(w); for (let j = 0; j + w <= k.length; j++) { wins.add(k.slice(j, j + w)); for (let m = 1; m < w; m++) prefixes.add(k.slice(j, j + m)); } }
  const maxW = Math.max(0, ...lens), maxSecret = Math.max(0, ...list.map((k) => k.length));
  const hardMax = Math.max(2 * maxLine, 2 * maxSecret + 64);   // a real secret is always held whole; only endless key text is flushed
  const gap = Math.max(256, maxLine >> 3);                      // early-flush decisions are made at most once per `gap` new characters
  /** Merged [start, end) spans of every window hit; `cov` leading characters are already known to be inside a hit. */
  const spans = (s, cov = 0) => {
    const hits = []; if (wins.size) for (const w of lens) for (let i = 0; i + w <= s.length; i++) if (wins.has(s.slice(i, i + w))) hits.push([i, i + w]);
    if (cov > 0) hits.push([0, Math.min(cov, s.length)]);
    if (!hits.length) return hits; hits.sort((a, b) => a[0] - b[0]);
    const out = [hits[0].slice()]; for (const [a, b] of hits.slice(1)) { const last = out[out.length - 1]; if (a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]); }
    return out;
  };
  /** s[0, upto) with every span (clipped to upto) replaced by one marker. */
  const render = (s, sp, upto = s.length) => {
    let out = "", pos = 0;
    for (const [a, b] of sp) { if (a >= upto) break; out += s.slice(pos, a) + "[redacted]"; pos = Math.min(b, upto); if (b >= upto) return out; }
    return out + s.slice(pos, upto);
  };
  const strip = (x) => (redact ? redact(x) : x);
  let raw = "";     // not yet stripped: a trailing incomplete escape sequence (plus the newest chunk)
  let buf = "";     // stripped, not yet written
  let cov = 0;      // leading characters of buf already inside a redacted hit (carried across a forced flush)
  let lastTry = 0;
  let sawNl = false;   // a newline arrived since the last flush (so buf.lastIndexOf is only paid for when it can find one)
  const intake = (final) => {
    let end = raw.length;
    if (!final) { const u = unfinishedEscape(raw); if (u !== -1 && raw.length - u <= MAX_ESCAPE) end = u; }
    const clean = strip(raw.slice(0, end)).replace(INVISIBLE, ""); buf += clean; raw = raw.slice(end);
    if (clean.includes("\n")) sawNl = true;
  };
  const emit = (upto) => { write(render(buf, spans(buf, cov), upto)); buf = buf.slice(upto); cov = Math.max(0, cov - upto); lastTry = 0; };
  const flush = () => {
    if (sawNl) { sawNl = false; const nl = buf.lastIndexOf("\n"); if (nl !== -1) emit(nl + 1); }
    if (buf.length > maxLine && buf.length - lastTry >= Math.max(gap, lastTry >> 2)) {   // geometric: a buffer that cannot be flushed (a long hit chain) is re-examined only after it grew by 25%
      lastTry = buf.length;
      // Hold back from the earliest point where a window could still be CONTINUING (the buffer ends with a prefix of one) ...
      let cut = buf.length;
      for (let m = Math.min(maxW - 1, buf.length); m >= 1; m--) if (prefixes.has(buf.slice(buf.length - m))) { cut = buf.length - m; break; }
      // ... and never cut inside a hit: move to the start of the merged span that contains the cut.
      const sp = spans(buf, cov);
      for (const [a, b] of sp) if (a < cut && cut < b) {
        cut = a;
        if (a === 0 && buf.length > hardMax) {   // one span outgrew the buffer (endless key text): flush it as ONE marker, remember what is still inside it
          const c2 = Math.max(1, buf.length - Math.max(0, maxW - 1)); const inside = sp.find(([x, y]) => x < c2 && c2 < y);
          write(render(buf, sp, c2)); buf = buf.slice(c2); cov = inside ? inside[1] - c2 : 0; lastTry = 0; return;
        }
        break;
      }
      if (cut > 0) emit(cut);
    }
  };
  return {
    push(chunk) { raw += chunk; intake(false); flush(); },
    end() { intake(true); if (buf) { write(render(buf, spans(buf, cov))); buf = ""; cov = 0; } },
  };
}
