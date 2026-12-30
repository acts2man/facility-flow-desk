/** Pure helpers for the citation / AWOL trainings page (migration 20261230170000). */

/** One https link per line (commas also split). Anything not https is dropped; the database re-checks. */
export function parseDocLinks(text) {
  return String(text || "")
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter((s) => /^https:\/\//i.test(s));
}

/** "Due Jan 8" style label from a yyyy-mm-dd date; empty when there is none. */
export function trainingDueLabel(ymd) {
  if (!ymd) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd));
  if (!m) return "";
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `Due ${names[Number(m[2]) - 1]} ${Number(m[3])}`;
}

/**
 * The overseer types the test in plain text:
 *   Q: What do you do first?
 *   - Call 911 *
 *   - Wait and see
 * A trailing * marks the right answer. Returns { questions, error }; questions is null when the box is blank.
 * Limits match the database (10 questions, 2-5 answers each).
 */
export function parseQuizText(text) {
  const raw = String(text || "").trim();
  if (!raw) return { questions: null, error: "" };
  const questions = [];
  let cur = null;
  for (const line0 of raw.split("\n")) {
    const line = line0.trim();
    if (!line) continue;
    const q = /^q\s*[:.)-]\s*(.+)$/i.exec(line);
    if (q) { cur = { q: q[1].trim(), options: [], answer: -1 }; questions.push(cur); continue; }
    const o = /^[-•]\s*(.+)$/.exec(line);
    if (o && cur) {
      let t = o[1].trim();
      if (/\*\s*$/.test(t)) { t = t.replace(/\*\s*$/, "").trim(); cur.answer = cur.options.length; }
      if (t) cur.options.push(t);
      continue;
    }
    return { questions: null, error: `I could not read this line: "${line.slice(0, 60)}". Start questions with Q: and answers with -` };
  }
  if (questions.length > 10) return { questions: null, error: "Use 10 questions at most." };
  for (const [i, q] of questions.entries()) {
    if (q.options.length < 2 || q.options.length > 5) return { questions: null, error: `Question ${i + 1} needs 2 to 5 answers.` };
    if (q.answer < 0) return { questions: null, error: `Question ${i + 1}: put a * after the right answer.` };
  }
  return { questions, error: "" };
}
