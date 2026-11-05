// Redact secrets from a stream that arrives in arbitrary chunks. A key split across two chunks is never matched by a per-chunk replace, so
// output is buffered up to a newline, redacted as whole lines, and only then written. A line longer than `maxLine` is flushed redacted but
// keeps its last (longest secret - 1) characters back (and never cuts through a complete secret), so a key straddling the flush boundary is still caught.
export function lineRedactor({ secrets, write, redact, maxLine = 64 * 1024 }) {
  const list = secrets.filter(Boolean); const keep = Math.max(0, ...list.map((s) => s.length)) - 1;
  const red = (s) => redact(list.reduce((t, k) => t.split(k).join("[redacted]"), s));
  let buf = "";
  return {
    push(chunk) {
      buf += chunk; const nl = buf.lastIndexOf("\n");
      if (nl !== -1) { write(red(buf.slice(0, nl + 1))); buf = buf.slice(nl + 1); }
      if (buf.length > maxLine) {
        let cut = Math.max(0, buf.length - keep);   // hold back the last (longest secret - 1) chars: a secret that CONTINUES in the next chunk starts there
        for (const k of list) for (let i = buf.indexOf(k); i !== -1; i = buf.indexOf(k, i + 1)) if (i < cut && i + k.length > cut) cut = i + k.length;   // never cut through a complete secret
        if (cut > 0) { write(red(buf.slice(0, cut))); buf = buf.slice(cut); }
      }
    },
    end() { if (buf) { write(red(buf)); buf = ""; } },
  };
}
