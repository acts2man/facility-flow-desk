// Redact secrets from a stream that arrives in arbitrary chunks. A key split across two chunks is never matched by a per-chunk replace, so
// output is buffered up to a newline, redacted as whole lines, and only then written. A line longer than `maxLine` is flushed redacted but
// holds back any tail that could still be the start of a secret (and never cuts through a complete match, even an overlapping one), so a key straddling the flush boundary is still caught.
export function lineRedactor({ secrets, write, redact, maxLine = 64 * 1024 }) {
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
