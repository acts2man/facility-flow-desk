// Trusted vitest reporter for verification steps. It lives in the read-only image, is passed by absolute path, and prints ONE evidence
// line that only counts if it carries the nonce the root runner handed it on fd 3 (an inherited pipe that vitest's worker processes do
// not receive). The runner ignores every other line, so test code printing "results" proves nothing.
import fs from "node:fs";

let nonce = "";
try { nonce = fs.readFileSync(3, "utf8").trim(); fs.closeSync(3); } catch { /* no nonce: evidence will not be accepted */ }

const clip = (s, n) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, n);
function collect(task, acc, titles = []) {
  const path = task.type === "suite" ? [...titles, task.name] : titles;
  if (task.type === "test" || task.type === "custom") {
    let st = task.result?.state ?? (task.mode === "skip" ? "skip" : task.mode === "todo" ? "todo" : "run");
    if (task.fails) st = "inverted";                          // it.fails() passes when the assertion FAILS: not proof of anything
    else if ((task.result?.retryCount ?? 0) > 0 || (task.retry ?? 0) > 0) st = "retried";   // flaky-by-design tests are not proof either
    acc.push({ name: [...titles, task.name].join(" > "), state: st === "pass" ? "passed" : st === "fail" ? "failed" : st, errors: (task.result?.errors ?? []).slice(0, 3).map((e) => ({ name: clip(e?.name, 60), message: clip(e?.message, 400) })) });
  }
  for (const t of task.tasks ?? []) collect(t, acc, task.type === "suite" ? path : titles);
}

export default class EvidenceReporter {
  onFinished(files = [], errors = []) {
    const out = files.map((f) => {
      const tests = []; for (const t of f.tasks ?? []) collect(t, tests, []);
      return { file: clip(f.filepath, 400), state: f.result?.state ?? "unknown", setupError: (f.result?.errors ?? []).length > 0, tests };
    });
    const doc = { v: 1, unhandled: (errors ?? []).length, files: out };
    process.stdout.write(`\nEVIDENCE:${nonce}:${Buffer.from(JSON.stringify(doc)).toString("base64")}\n`);
  }
}
