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


const run = (make, chunks, opts = {}) => { const out = []; const r = make({ secrets: [KEY], redact: stripTerminal, write: (t) => out.push(t), ...opts }); for (const c of chunks) r.push(c); r.end(); return out.join(""); };
const chunked = (s, n) => { const a = []; for (let i = 0; i < s.length; i += n) a.push(s.slice(i, i + n)); return a; };
/** What a perfect, non-streaming redactor would print: strip first, then replace every secret. */
const whole = (text, secrets = [KEY]) => { const s = stripTerminal(text); const spans = []; for (const k of secrets) for (let i = s.indexOf(k); i !== -1; i = s.indexOf(k, i + 1)) spans.push([i, i + k.length]); spans.sort((a, b) => a[0] - b[0]); let o = "", pos = 0; let cs = -1, ce = -1; const emit = () => { if (cs >= 0) { o += s.slice(pos, cs) + "[redacted]"; pos = ce; } }; for (const [a, b] of spans) { if (cs >= 0 && a <= ce) ce = Math.max(ce, b); else { emit(); cs = a; ce = b; } } emit(); return o + s.slice(pos); };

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
