import { describe, it, expect } from "vitest";
import { lineRedactor } from "../../../../scripts/agent/lib/lineRedactor.mjs";
import { stripTerminal } from "../../../../scripts/agent/lib/hostedGuards.mjs";

const KEY = "sk-ant-api03-" + "Zq7Lm2Xv9K".repeat(9) + "Ab3De";   // 108 characters, like a real key
const ESC = "\u001b[0m";

/** CONTROL: the implementation that was merged in #1006 (e0b6a630), verbatim. It hands the caller's strip function text that is already split. */
function legacyLineRedactor({ secrets, write, redact, maxLine = 64 * 1024 }) {
  const list = secrets.filter(Boolean); const keep = Math.max(0, ...list.map((s) => s.length)) - 1;
  const once = (s) => {   // replace the UNION of all matches, so overlapping secrets leave no tail behind
    const spans = []; for (const k of list) for (let i = s.indexOf(k); i !== -1; i = s.indexOf(k, i + 1)) spans.push([i, i + k.length]);
    if (!spans.length) return s; spans.sort((x, y) => x[0] - y[0]);
    let out = "", pos = 0, [cs, ce] = spans[0];
    for (const [a, b] of spans.slice(1)) { if (a <= ce) ce = Math.max(ce, b); else { out += s.slice(pos, cs) + "[redacted]"; pos = ce; cs = a; ce = b; } }
    return out + s.slice(pos, cs) + "[redacted]" + s.slice(ce);
  };
  const red = (s) => once(redact(once(s)));   // before AND after terminal-code stripping: a key with an escape sequence inside it is joined by the stripping
  let buf = "";
  return {
    push(chunk) {
      buf += chunk; const nl = buf.lastIndexOf("\n");
      if (nl !== -1) { write(red(buf.slice(0, nl + 1))); buf = buf.slice(nl + 1); }
      if (buf.length > maxLine) {
        // Hold back everything from the earliest point where a secret could still be CONTINUING (the buffer ends with a prefix of it), then
        // never cut inside a complete match (move to its START: the whole span stays buffered until it can be redacted as a unit).
        let cut = buf.length;
        for (const k of list) for (let p = Math.max(0, buf.length - k.length + 1); p < buf.length; p++) if (k.startsWith(buf.slice(p))) { cut = Math.min(cut, p); break; }
        for (let moved = true; moved;) { moved = false; for (const k of list) for (let i = buf.indexOf(k); i !== -1; i = buf.indexOf(k, i + 1)) if (i < cut && i + k.length > cut) { cut = i; moved = true; } }
        if (cut > 0) { write(red(buf.slice(0, cut))); buf = buf.slice(cut); }
      }
    },
    end() { if (buf) { write(red(buf)); buf = ""; } },
  };
}


/** CONTROL 2: the redactor from commit 2963444e (second version), verbatim apart from renamed identifiers. */
const V2_MAX_ESCAPE = 4096;
const V2_WINDOW = 12;
const V2_ST = "\u001b\\";

/** Index of the start of an escape sequence that begins in `raw` and is not complete by its end, or -1. */
function v2UnfinishedEscape(raw) {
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
      const st = raw.indexOf(V2_ST, i + 2); if (st === -1) return i; end = st + 2;
    } else end = i + 2;   // two-character escape, or an ESC stripTerminal drops on its own
    i = raw.indexOf("\u001b", end);
  }
  return -1;
}

function lineRedactorV2({ secrets, write, redact, maxLine = 64 * 1024 }) {
  const list = secrets.filter(Boolean);
  const wins = new Set(), prefixes = new Set(), lens = new Set();
  for (const k of list) { const w = Math.min(V2_WINDOW, k.length); lens.add(w); for (let j = 0; j + w <= k.length; j++) { wins.add(k.slice(j, j + w)); for (let m = 1; m < w; m++) prefixes.add(k.slice(j, j + m)); } }
  const maxW = Math.max(0, ...lens), maxSecret = Math.max(0, ...list.map((k) => k.length));
  const hardMax = Math.max(2 * maxLine, 2 * maxSecret + 64);   // a real secret is always held whole; only endless key text is flushed
  /** Merged [start, end) spans of every window hit (a whole secret is a chain of overlapping windows). */
  const spans = (s) => {
    const hits = []; for (const w of lens) for (let i = 0; i + w <= s.length; i++) if (wins.has(s.slice(i, i + w))) hits.push([i, i + w]);
    if (!hits.length) return hits; hits.sort((a, b) => a[0] - b[0]);
    const out = [hits[0].slice()]; for (const [a, b] of hits.slice(1)) { const last = out[out.length - 1]; if (a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]); }
    return out;
  };
  const once = (s) => {
    if (!wins.size) return s; const sp = spans(s); if (!sp.length) return s;
    let out = "", pos = 0; for (const [a, b] of sp) { out += s.slice(pos, a) + "[redacted]"; pos = b; } return out + s.slice(pos);
  };
  const strip = (s) => (redact ? redact(s) : s);
  let raw = "";     // not yet stripped: a trailing incomplete escape sequence (plus the newest chunk)
  let buf = "";     // stripped, not yet written
  const intake = (final) => {
    let end = raw.length;
    if (!final) { const u = v2UnfinishedEscape(raw); if (u !== -1 && raw.length - u <= V2_MAX_ESCAPE) end = u; }
    buf += strip(raw.slice(0, end)); raw = raw.slice(end);
  };
  const flush = () => {
    const nl = buf.lastIndexOf("\n");
    if (nl !== -1) { write(once(buf.slice(0, nl + 1))); buf = buf.slice(nl + 1); }
    if (buf.length > maxLine) {
      // Hold back from the earliest point where a window could still be CONTINUING (the buffer ends with a prefix of one) ...
      let cut = buf.length;
      for (let m = Math.min(maxW - 1, buf.length); m >= 1; m--) if (prefixes.has(buf.slice(buf.length - m))) { cut = buf.length - m; break; }
      // ... and never cut inside a hit: move to the start of the merged span that contains the cut.
      for (const [a, b] of spans(buf)) if (a < cut && cut < b) { cut = a; break; }
      // A single span can outgrow the buffer (endless key text): flush it as one marker rather than grow without bound.
      if (cut === 0 && buf.length > hardMax) cut = Math.max(1, buf.length - Math.max(0, maxW - 1));
      if (cut > 0) { write(once(buf.slice(0, cut))); buf = buf.slice(cut); }
    }
  };
  return {
    push(chunk) { raw += chunk; intake(false); flush(); },
    end() { intake(true); if (buf) { write(once(buf)); buf = ""; } },
  };
}

const run = (make, chunks, opts = {}) => { const out = []; const r = make({ secrets: [KEY], redact: stripTerminal, write: (t) => out.push(t), ...opts }); for (const c of chunks) r.push(c); r.end(); return out.join(""); };
const chunked = (s, n) => { const a = []; for (let i = 0; i < s.length; i += n) a.push(s.slice(i, i + n)); return a; };
/** What a perfect, non-streaming redactor prints: strip first, then replace the union of every 12-character window of every secret. */
const WIN = 12;
const whole = (text, secrets = [KEY]) => {
  const s = stripTerminal(text); const hits = [];
  for (const k of secrets) { const w = Math.min(WIN, k.length); const set = new Set(); for (let j = 0; j + w <= k.length; j++) set.add(k.slice(j, j + w)); for (let i = 0; i + w <= s.length; i++) if (set.has(s.slice(i, i + w))) hits.push([i, i + w]); }
  hits.sort((x, y) => x[0] - y[0]); let o = "", pos = 0, cs = -1, ce = -1; const emit = () => { if (cs >= 0) { o += s.slice(pos, cs) + "[redacted]"; pos = ce; } };
  for (const [a, b] of hits) { if (cs >= 0 && a <= ce) ce = Math.max(ce, b); else { emit(); cs = a; ce = b; } } emit(); return o + s.slice(pos);
};
/** No 12-character window of the key may ever appear in what was printed. */
const windows = (k) => { const w = new Set(), n = Math.min(WIN, k.length); for (let j = 0; j + n <= k.length; j++) w.add(k.slice(j, j + n)); return w; };
const leaks = (out, k = KEY) => [...windows(k)].some((w) => out.includes(w));

// The exact scenario the independent reviewer reproduced: a line longer than maxLine, the key split by the early flush, escape codes inside it.
const REVIEWER = [ "x".repeat(400) + KEY.slice(0, 60) + ESC.repeat(40), KEY.slice(60) + "\n" ];

describe("lineRedactor: terminal escape codes inside a secret, combined with an early flush", () => {
  it("CONTROL: the previous implementation leaks the complete key in the reviewer's scenario", () => {
    const out = run(legacyLineRedactor, REVIEWER, { maxLine: 300 });
    expect(stripTerminal(out)).toContain(KEY);   // the whole 108-character key is reconstructable from what was written
  });
  it("the fixed implementation does not: no part of the key survives, and the surrounding text is intact", () => {
    const out = run(lineRedactor, REVIEWER, { maxLine: 300 });
    expect(stripTerminal(out)).not.toContain(KEY.slice(0, 12)); expect(out).not.toContain(KEY.slice(0, 12)); expect(stripTerminal(out)).not.toContain(KEY.slice(-12));
    expect(out).toBe(whole(REVIEWER.join("")));
    expect(out).toContain("[redacted]"); expect(out.startsWith("x".repeat(400))).toBe(true);
  });
  it("the same holds for every maxLine and every chunk size around the boundary", () => {
    const text = REVIEWER.join("");
    for (const maxLine of [1, 2, 7, 50, 300, 449, 450, 500, 1000]) for (const n of [1, 3, 17, 64, 400, 401, 10_000]) expect(run(lineRedactor, chunked(text, n), { maxLine }), `maxLine ${maxLine} chunk ${n}`).toBe(whole(text));
  });
  it("an escape sequence split across two reads is held until it is complete (never printed as fragments between key halves)", () => {
    const text = `a ${KEY.slice(0, 40)}\u001b[3`, rest = `1m${KEY.slice(40)} b\n`;
    for (const maxLine of [5, 20, 64 * 1024]) { const out = run(lineRedactor, [text, rest], { maxLine }); expect(out, `maxLine ${maxLine}`).toBe("a [redacted] b\n"); }
    for (const seq of ["\u001b[1;31m", "\u001b]0;title\u0007", "\u001b]8;;http://x\u001b\\", "\u001bP1;2|data\u001b\\", "\u001bM"]) for (let cut = 1; cut < seq.length; cut++) {
      const t = `q ${KEY.slice(0, 50)}${seq}${KEY.slice(50)} z\n`; const a = t.indexOf(seq) + cut; expect(run(lineRedactor, [t.slice(0, a), t.slice(a)], { maxLine: 10 }), JSON.stringify(seq) + cut).toBe(whole(t));
    }
  });
});

describe("lineRedactor: the second review's findings on this change", () => {
  const TAIL = KEY.slice(13);
  it("1. hitting the 4096-character escape cap on an unterminated DCS/OSC/APC/PM/SOS never prints the key", () => {
    for (const intro of ["\u001bP", "\u001b]", "\u001b_", "\u001b^", "\u001bX"]) for (const maxLine of [10, 64 * 1024]) {
      const out = run(lineRedactor, [intro + "j".repeat(4100) + "sk-ant-api03-", TAIL + " after\n"], { maxLine });
      expect(leaks(out), JSON.stringify(intro)).toBe(false); expect(out).toContain("after");
    }
  });
  it("2. a DCS body containing ESC cannot be cut at its inner ESC so that its tail prints between the halves of a key", () => {
    for (const mid of ["\u200b", "x", ""]) for (const maxLine of [1, 8, 64 * 1024]) {
      const out = run(lineRedactor, ["pre " + KEY.slice(0, 40) + "\u001bP\u001b[3", "1m" + mid + "\u001b\\" + KEY.slice(40) + " post\n"], { maxLine });
      expect(leaks(out), `mid ${JSON.stringify(mid)} maxLine ${maxLine}`).toBe(false); expect(out).toContain("post");
    }
    // every split point of the whole stream, every maxLine
    const t = "pre " + KEY.slice(0, 40) + "\u001bP\u001b[31m\u200b\u001b\\" + KEY.slice(40) + " post\n";
    for (const maxLine of [1, 8, 64 * 1024]) for (let a = 0; a <= t.length; a += 3) for (let b = a; b <= t.length; b += 11) expect(leaks(run(lineRedactor, [t.slice(0, a), t.slice(a, b), t.slice(b)], { maxLine })), `${a}/${b}/${maxLine}`).toBe(false);
  });
  it("a single stray character in the middle of the key does not let either half through", () => {
    for (const ch of ["x", "\u200b", "\r", "-"]) for (let cut = 13; cut < KEY.length - 12; cut += 9) expect(leaks(run(lineRedactor, [KEY.slice(0, cut) + ch + KEY.slice(cut) + "\n"])), `${JSON.stringify(ch)} at ${cut}`).toBe(false);
  });
  it("an escape-eaten public prefix does not expose the secret part", () => {
    expect(leaks(run(lineRedactor, ["\u001b[1" + KEY + "\n"]))).toBe(false); expect(leaks(run(lineRedactor, ["\u001b]sk-ant-api03-" + ESC + TAIL + "\n"]))).toBe(false);
  });
  it("3. escapes that are not the start of a longer sequence (ESC 7, ESC 8, ESC =, ESC c, ESC + lowercase) do not hold output back", () => {
    for (const e of ["\u001b7", "\u001b8", "\u001b=", "\u001bc", "\u001bz", "\u001bM"]) { const w = []; const r = lineRedactor({ secrets: [KEY], redact: stripTerminal, write: (t) => w.push(t) }); r.push(e + "progress 10%\n"); expect(w.join(""), JSON.stringify(e)).toBe(stripTerminal(e + "progress 10%\n")); expect(w.length, "written immediately, not held until end()").toBe(1); }
    const w = []; const r = lineRedactor({ secrets: [KEY], redact: stripTerminal, write: (t) => w.push(t) }); r.push("visible\u001b"); r.push("[31mred\n"); expect(w.join("")).toBe("visiblered\n");   // a lone ESC at the end IS held until its sequence completes
  });
  it("5. a secret that overlaps itself on a long stream is linear (the old flush loop was quadratic)", () => {
    const t0 = Date.now(); const out = []; const r = lineRedactor({ secrets: ["aaaaaaaaaaaaaaa"], redact: stripTerminal, write: (t) => out.push(t), maxLine: 1000 });
    for (let i = 0; i < 300; i++) r.push("a".repeat(1000)); r.end(); expect(Date.now() - t0).toBeLessThan(10_000); expect(out.join("")).not.toContain("aaaaaaaaaaaaaaa");
  });
  it("an endless run of key text cannot grow the buffer without bound", () => {
    const out = []; const r = lineRedactor({ secrets: [KEY], redact: stripTerminal, write: (t) => out.push(t), maxLine: 500 });
    for (let i = 0; i < 400; i++) r.push(KEY); r.end(); const printed = out.join(""); expect(leaks(printed)).toBe(false); expect(out.length).toBeGreaterThan(5);   // flushed along the way
  });
});

describe("lineRedactor: the third review's findings", () => {
  const stream = (make, text, n, opts = {}, secrets = [KEY]) => { const out = []; const r = make({ secrets, redact: stripTerminal, write: (t) => out.push(t), ...opts }); for (let i = 0; i < text.length; i += n) r.push(text.slice(i, i + n)); r.end(); return out.join(""); };
  it("1. a forced flush of endless key text never prints a 12-character window (aligned periodic stream, default maxLine, 4096-byte reads)", () => {
    const piece = KEY.slice(40, 104);
    for (const off of [0, 1, 11, 22, 33, 63]) {
      const text = (piece + piece).slice(off, off + 64) .repeat(1); let long = ""; while (long.length < 140_000 + 64) long += piece; long = long.slice(off) + "\n";
      expect(leaks(stream(lineRedactor, long, 4096)), `offset ${off}`).toBe(false); expect(text.length).toBeGreaterThan(0);
    }
    let whole = ""; while (whole.length < 140_000) whole += KEY; expect(leaks(stream(lineRedactor, whole + "\n", 4096)), "key from its start").toBe(false);
    expect(leaks(stream(lineRedactor, whole.slice(7) + " tail text\n", 777))).toBe(false);
  });
  it("1b. the same, with the stream ending or changing right after the forced flush (the kept characters are not printed in clear)", () => {
    let long = ""; while (long.length < 140_000) long += KEY.slice(40, 104);
    for (const after of ["", "\n", " plain text after\n", "!"]) expect(leaks(stream(lineRedactor, long.slice(5) + after, 4096)), JSON.stringify(after)).toBe(false);
  });
  it("1c. CONTROL: the previous commit's redactor (2963444e, embedded verbatim below) printed contiguous key characters in the reviewer's scenario", () => {
    const piece = KEY.slice(40, 104); let long = piece.slice(22); while (long.length < 33 * 4096) long += piece; long = long.slice(0, 33 * 4096) + "\n";   // 33 pushes of 4096, then a newline
    expect(leaks(stream(lineRedactorV2, long, 4096))).toBe(true); expect(leaks(stream(lineRedactor, long, 4096))).toBe(false);
  });
  it("a secret shorter than 12 characters is also safe under a forced flush", () => {
    const sec = "ab-~xyz"; let long = ""; while (long.length < 140_000) long += sec;
    for (const off of [0, 3]) expect(stream(lineRedactor, long.slice(off) + "\n", 4096, {}, [sec])).not.toContain(sec);
  });
  it("2. small reads of endless key text and of a self-overlapping secret stay fast", () => {
    const t0 = Date.now(); let k = ""; while (k.length < 600_000) k += KEY; stream(lineRedactor, k, 64); expect(Date.now() - t0).toBeLessThan(15_000);
    const t1 = Date.now(); const out = stream(lineRedactor, "a".repeat(200_000), 1, {}, ["aaaaaaaaaaaaaaa"]); expect(out).not.toContain("aaaaaaaaaaaaaaa"); expect(Date.now() - t1).toBeLessThan(15_000);
  });
  it("3. ESC ESC [ ... split at the chunk boundary does not leave the rest of the sequence visible", () => {
    const out = run(lineRedactor, ["sk-an\u001b\u001b", "[1m" + KEY.slice(5) + " rest\n"]); expect(leaks(out)).toBe(false); expect(out).not.toContain("[1m");
    for (const seq of ["\u001b\u001b[1;31m", "\u001b\u001b]0;title\u0007", "\u001b\u001bP body \u001b\\"]) for (let cut = 1; cut < seq.length; cut++) {
      const t = "pre " + KEY.slice(0, 50) + seq + KEY.slice(50) + " post\n"; const a = t.indexOf(seq) + cut; expect(leaks(run(lineRedactor, [t.slice(0, a), t.slice(a)], { maxLine: 5 })), JSON.stringify(seq) + cut).toBe(false);
    }
  });
  it("5. invisible characters that stripTerminal keeps (CR, soft hyphen, zero-width characters, BOM) cannot split the key into short pieces", () => {
    for (const ch of ["\r", "\u00ad", "\u200b", "\u200c", "\u200d", "\u2060", "\ufeff"]) { let t = ""; for (let i = 0; i < KEY.length; i++) t += KEY[i] + (i % 7 === 6 ? ch : ""); expect(leaks(run(lineRedactor, [t + "\n"])), JSON.stringify(ch)).toBe(false); expect(run(lineRedactor, [t + "\n"])).toBe("[redacted]\n"); }
  });
});

describe("lineRedactor: ordinary behaviour is preserved", () => {
  it("normal secrets, fragmented secrets and secrets split at every byte are replaced; other text is untouched", () => {
    const t = `before ${KEY} after\nsecond line without a secret\n${KEY}${KEY}\nend`;
    expect(run(lineRedactor, [t])).toBe(whole(t)); expect(run(lineRedactor, chunked(t, 1))).toBe(whole(t));
    for (let cut = 1; cut < KEY.length; cut += 7) expect(run(lineRedactor, [`k=${KEY.slice(0, cut)}`, `${KEY.slice(cut)}\n`])).toBe("k=[redacted]\n");
    expect(run(lineRedactor, ["plain\n", "text only"])).toBe("plain\ntext only"); expect(run(lineRedactor, [])).toBe("");
  });
  it("ANSI colour codes around and inside a secret", () => {
    const t = `\u001b[31merror:\u001b[0m ${KEY.slice(0, 30)}${ESC}${KEY.slice(30, 70)}\u001b[1m${KEY.slice(70)}\u001b[0m done\n`;
    for (const n of [1, 5, 13, 1000]) for (const maxLine of [3, 40, 64 * 1024]) expect(run(lineRedactor, chunked(t, n), { maxLine }), `${n}/${maxLine}`).toBe("error: [redacted] done\n");
  });
  it("two secrets, overlapping, forced flushes", () => {
    const a = "SECRET-ALPHA-1234567890", b = "ALPHA-1234567890-OMEGA"; const t = "x".repeat(5) + "SECRET-ALPHA-1234567890-OMEGA" + "y".repeat(30);
    for (const n of [1, 3, 9]) { const out = []; const r = lineRedactor({ secrets: [a, b], redact: stripTerminal, write: (s) => out.push(s), maxLine: 10 }); for (const c of chunked(t, n)) r.push(c); r.end(); expect(out.join(""), `chunk ${n}`).toBe(whole(t, [a, b])); }
  });
  it("long output streams: text is written while it arrives (not held until the end) and the buffer stays bounded", () => {
    const writes = []; const r = lineRedactor({ secrets: [KEY], redact: stripTerminal, write: (t) => writes.push(t), maxLine: 1000 });
    const line = "l".repeat(250) + "\n"; for (let i = 0; i < 2000; i++) r.push(line); expect(writes.join("").length).toBeGreaterThan(400_000);   // newline-terminated text is flushed immediately
    let maxHeld = 0; const probe = []; const r2 = lineRedactor({ secrets: [KEY], redact: stripTerminal, write: (t) => probe.push(t), maxLine: 1000 });
    for (let i = 0; i < 300; i++) { r2.push("z".repeat(997)); maxHeld = Math.max(maxHeld, 997 * (i + 1) - probe.join("").length); }   // one endless line, no newline
    expect(maxHeld).toBeLessThan(1000 + 997 + KEY.length + 10); r2.end(); expect(probe.join("")).toBe("z".repeat(997 * 300));
  });
  it("an endless unterminated escape sequence cannot grow the buffer without bound or hide text forever", () => {
    const probe = []; const r = lineRedactor({ secrets: [KEY], redact: stripTerminal, write: (t) => probe.push(t), maxLine: 500 });
    r.push("\u001b[" + "9".repeat(50_000)); r.push("visible text\n"); r.end();
    expect(probe.join("")).toContain("visible text"); expect(probe.join("")).not.toContain("\u001b");
  });
  it("2 MB without a newline is fast", () => { const t0 = Date.now(); const out = run(lineRedactor, chunked("a".repeat(2_000_000), 4096), { maxLine: 64 * 1024 }); expect(out.length).toBe(2_000_000); expect(Date.now() - t0).toBeLessThan(5000); });
});

describe("lineRedactor: randomized equivalence with a non-streaming redactor", () => {
  it("20,000 random streams (escapes inside keys, random chunking, random maxLine, one or two secrets) never differ from the whole-text result", () => {
    let seed = 12345; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const k2 = "AB-OVERLAP-" + KEY.slice(20, 44); const ESCS = [ESC, "\u001b[1;31m", "\u001b]0;t\u0007", "\u001b[K", "\u001bM"];
    for (let t = 0; t < 20_000; t++) {
      const secrets = rnd(2) ? [KEY] : [KEY, k2]; let text = "";
      for (let i = 0, n = 1 + rnd(5); i < n; i++) {
        text += "a".repeat(rnd(40)); const s = secrets[rnd(secrets.length)]; const full = rnd(5) > 0; const body = full ? s : s.slice(0, 1 + rnd(s.length - 1));
        let withEsc = ""; for (const ch of body) { withEsc += ch; if (rnd(12) === 0) withEsc += ESCS[rnd(ESCS.length)].repeat(1 + rnd(3)); } text += withEsc + (rnd(3) ? "" : "\n") + "b".repeat(rnd(15));
      }
      const out = []; const r = lineRedactor({ secrets, redact: stripTerminal, write: (x) => out.push(x), maxLine: 1 + rnd(120) });
      for (let i = 0; i < text.length;) { const n = 1 + rnd(11); r.push(text.slice(i, i + n)); i += n; } r.end();
      const got = out.join(""), want = whole(text, secrets);
      if (got !== want) throw new Error(`mismatch at iteration ${t}: ${JSON.stringify({ text, got, want })}`);
    }
  });
});

describe("lineRedactor: property fuzz, different alphabet (DCS-family sequences, nested escapes, stray characters)", () => {
  it("20,000 streams: no 12-character window of any secret is ever printed, and nothing else is lost", () => {
    let seed = 987654321; const rnd = (n) => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed % n; };
    const ESCS = ["\u001b[0m", "\u001b[1;31m", "\u001b]0;t\u0007", "\u001b]8;;u\u001b\\", "\u001bP1;2|d\u001b\\", "\u001bPx\u001b[3\u001b\\", "\u001b^pm\u001b\\", "\u001b_apc\u001b\\", "\u001bXsos\u001b\\", "\u001b7", "\u001bM", "\u001b", "\u001b[", "\u001bP", "\u001b]", "\u200b", "\r", "\u00e9", "\u{1F600}"];
    const k2 = "Xaa-" + KEY.slice(30, 60);
    for (let t = 0; t < 20_000; t++) {
      const secrets = rnd(2) ? [KEY] : [KEY, k2]; let text = "";
      for (let i = 0, n = 1 + rnd(5); i < n; i++) {
        text += "a".repeat(rnd(30)); const sct = secrets[rnd(secrets.length)]; const body = rnd(5) ? sct : sct.slice(0, 1 + rnd(sct.length - 1)); let w = "";
        for (const ch of body) { w += ch; if (rnd(10) === 0) w += ESCS[rnd(ESCS.length)]; } text += w + (rnd(3) ? "" : "\n") + "b".repeat(rnd(12));
      }
      const out = []; const r = lineRedactor({ secrets, redact: stripTerminal, write: (x) => out.push(x), maxLine: 1 + rnd(150) });
      for (let i = 0; i < text.length;) { const n = 1 + rnd(13); r.push(text.slice(i, i + n)); i += n; } r.end();
      const got = out.join(""); for (const k of secrets) if (leaks(got, k)) throw new Error(`LEAK at iteration ${t}: ${JSON.stringify({ text, got })}`);
    }
  });
});
