// The AI Developer's open question to the person reading the screen.
//
// WHY THIS EXISTS. Measured on live 2026-12-02: the agent asked four reporters
// a question on 2026-12-01 20:57 PT (TKT-01030, 01055, 01061, 01065) and
// twenty-four hours later had received ZERO replies. The loop itself works -
// `ai_dev_ask_reporter` posts the question onto the ticket and ANY non-internal
// reply fires `trg_ai_dev_reporter_reply_resumes_work`, which queues the
// reassessment the dispatcher picks up (migration 20261202100000). Nobody had
// been TOLD. A question on a support ticket is seen only by somebody who opens
// /support, finds yesterday's ticket and reads the thread, and nothing anywhere
// said there was something to read.
//
// So the question comes to them: the assistant that hovers on every page says
// there is one, and takes the answer. The answer is written with the ordinary
// `postReply` path, so the existing trigger resumes the work untouched.
//
// Pure module: no React, no DOM, no network, so the rules are tested directly.

// Short enough that one sentence clears it; long enough that "yes" does not
// restart an investigation that then asks the same thing again.
export const MIN_ANSWER_CHARS = 10;
export const MAX_ANSWER_CHARS = 4000;

/**
 * Normalise what `ai_dev_my_open_question()` returned into the one question to
 * show, or null. The function already orders oldest first and caps at five; we
 * take the oldest, because the one that has been waiting longest is the one
 * holding work up.
 */
export function pickQuestion(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const row = rows.find((r) => r && r.ticket_id && String(r.question || "").trim());
  if (!row) return null;
  return {
    ticketId: row.ticket_id,
    ticketNumber: row.ticket_number || null,
    subject: row.subject || null,
    question: String(row.question).trim(),
    askedAt: row.asked_at || null,
  };
}

/** How many other questions are waiting behind this one. */
export function otherQuestionCount(rows) {
  if (!Array.isArray(rows)) return 0;
  return Math.max(0, rows.filter((r) => r && r.ticket_id && String(r.question || "").trim()).length - 1);
}

/** Is this answer good enough to send? Returns { ok, problem }. */
export function validateAnswer(text) {
  const body = String(text || "").trim();
  if (!body) return { ok: false, problem: "Type your answer first." };
  if (body.length < MIN_ANSWER_CHARS) {
    const n = MIN_ANSWER_CHARS - body.length;
    return { ok: false, problem: `${n} more character${n === 1 ? "" : "s"} — a short sentence is plenty.` };
  }
  if (body.length > MAX_ANSWER_CHARS) {
    return { ok: false, problem: `That is longer than ${MAX_ANSWER_CHARS} characters. Please shorten it, or reply on the ticket itself.` };
  }
  return { ok: true, problem: null };
}

/** The answer exactly as it is written to the ticket. Trimmed, never reworded. */
export function answerBody(text) {
  return String(text || "").trim();
}

/** "asked yesterday" / "asked 3 days ago" — plain, and never a future claim. */
export function askedAgo(askedAt, now = new Date()) {
  if (!askedAt) return "";
  const then = new Date(askedAt);
  if (Number.isNaN(then.getTime())) return "";
  const hours = Math.floor((now.getTime() - then.getTime()) / 3600000);
  if (hours < 0) return "";
  if (hours < 1) return "just now";
  if (hours < 2) return "an hour ago";
  if (hours < 24) return `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

/**
 * The line the panel leads with. It says what is being asked for and why it
 * matters, and never pretends the work is finished.
 */
export function promptHeadline(question) {
  if (!question) return "";
  const ref = question.ticketNumber ? ` about ${question.ticketNumber}` : "";
  return `The AI developer has a question${ref}`;
}

/** The thread turns to render in the panel when a question is waiting. */
export function questionThread(question) {
  if (!question) return [];
  const ago = askedAgo(question.askedAt);
  const when = ago ? ` (asked ${ago})` : "";
  const lead = question.subject
    ? `About your ticket **${question.ticketNumber || ""}** — ${question.subject}${when}:`
    : `About your ticket${when}:`;
  return [
    { role: "assistant", content: `${lead}\n\n${question.question}` },
  ];
}
