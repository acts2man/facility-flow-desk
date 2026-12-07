// Structured support-ticket intake: the questions a reporter must answer
// before a ticket can be submitted, and how those answers become the text the
// AI Developer reads.
//
// WHY THIS EXISTS
// Until now `support_ticket.description` was OPTIONAL and nothing checked its
// length, so real live tickets read "PAYMENT METHOD" and "EDITH TSHIMANG" with
// no body at all. The AI Developer's assessment reads exactly
// `support_ticket.subject` + `description` + the thread messages
// (`ai_developer_thread_context_raw`), so a one-line ticket gives it nothing to
// work from: it either asks a round of questions (a day lost per round) or
// files the ticket as a how-to question. TKT-01067 is the worked example - it
// was filed as "How to add new lead when they was once a resident" and only a
// code investigation showed the employee had no path to follow at all.
//
// THE DESIGN
// One required question decides the shape of the rest: is something broken, or
// is something missing? The follow-ups are the ones that answer what an
// assessment actually has to produce - what the reporter was doing, what
// happened, what they expected, and (for new work) what "done" looks like,
// which is the seed of the acceptance criteria the implement stage refuses to
// run without.
//
// Nothing here reaches the database schema. The answers are rendered into
// `description` as a stable markdown block, so EVERY existing reader - the
// agent, the admin screens, the notification emails, the chat thread - gets
// the context with no other change; the raw answers also go into the existing
// client-owned `page_context.intake` so they stay machine-readable.
//
// Pure module: no React, no DOM, no network. The rules are tested directly.

export const INTAKE_VERSION = 1;

// The free-text floor. Short enough that a real answer clears it in one
// sentence; long enough that "idk" and "its broken" do not.
export const MIN_ANSWER_CHARS = 15;
// And the whole thing has to add up to a paragraph, not three fragments.
export const MIN_TOTAL_CHARS = 120;

// Answers that are technically long enough but say nothing. Checked against
// the whole trimmed answer, never against a substring, so "I do not know which
// invoice it was, but it happened on Monday" is accepted while "I don't know"
// is not.
const FILLER_ANSWERS = [
  "idk", "i dont know", "i don't know", "dont know", "don't know", "no idea",
  "na", "n/a", "none", "nothing", "nil", "no", "yes", "same", "same as above",
  "see above", "see subject", "as above", "as per subject", "above",
  "unknown", "not sure", "???", "test", "testing", "asdf", "tbd", "?",
  "it doesnt work", "it doesn't work", "its broken", "it's broken", "broken",
  "not working", "doesnt work", "doesn't work", "help", "please fix", "fix it",
];

function normalizeForFiller(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[.!,;:'"`*_-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Is this answer present in form only? */
export function isFiller(text) {
  const n = normalizeForFiller(text);
  if (!n) return true;
  return FILLER_ANSWERS.includes(n);
}

/**
 * The kinds of request. `value` is stored; the follow-up questions hang off
 * each one. Ordered by how often they come up, commonest first.
 */
export const REQUEST_TYPES = [
  {
    value: "broken",
    label: "Something is broken or wrong",
    hint: "It errors, shows the wrong number, or does not do what it used to.",
  },
  {
    value: "missing",
    label: "Something is missing — I need something new",
    hint: "The CRM cannot do this at all yet, or not the way the job needs.",
  },
  {
    value: "how_to",
    label: "I don't know how to do something",
    hint: "It may already be possible and I cannot find it.",
  },
  {
    value: "data",
    label: "A record is wrong and needs correcting",
    hint: "One resident, invoice, timecard or payment holds the wrong information.",
  },
  {
    value: "friction",
    label: "Something works but it is painful or slow",
    hint: "Too many clicks, too slow, or easy to get wrong.",
  },
];

export const REQUEST_TYPE_VALUES = REQUEST_TYPES.map((t) => t.value);

export function requestTypeLabel(value) {
  return REQUEST_TYPES.find((t) => t.value === value)?.label || value || "—";
}

// A question is { id, label, help, placeholder, kind, required, options, rows }.
// kind: "text" (one line) | "long" (textarea, carries the char floor) | "choice".
// A "choice" question never carries the char floor - picking an option IS the
// answer.

// Asked whatever the request type is.
const COMMON_QUESTIONS = [
  {
    id: "where",
    label: "Where in the CRM does this happen?",
    help: "The screen, and how you get to it. We prefill this from the page you came from — correct it if it is wrong.",
    placeholder: "e.g. Residents → open a resident → Billing tab",
    kind: "text",
    required: true,
  },
];

const BROKEN_QUESTIONS = [
  {
    id: "steps",
    label: "What do you do, step by step, to see it?",
    help: "Number the steps. This is the single most useful thing you can write: it is how the problem gets reproduced.",
    placeholder: "1. Open the Check Register\n2. Click Record Payment\n3. Pick Chase 2327\n4. Click Save",
    kind: "long",
    required: true,
    rows: 4,
  },
  {
    id: "actual",
    label: "What happens?",
    help: "Copy any error message exactly, word for word.",
    placeholder: 'e.g. Nothing happens, and a red box says "Could not save payment".',
    kind: "long",
    required: true,
    rows: 3,
  },
  {
    id: "expected",
    label: "What did you expect to happen instead?",
    help: "Obvious to you, not to anyone reading it later.",
    placeholder: "e.g. The payment should save and show up in the register with today's date.",
    kind: "long",
    required: true,
    rows: 3,
  },
  {
    id: "frequency",
    label: "Does it happen every time?",
    kind: "choice",
    required: true,
    options: [
      { value: "always", label: "Every time" },
      { value: "sometimes", label: "Sometimes" },
      { value: "once", label: "Once so far" },
      { value: "unsure", label: "Not sure" },
    ],
  },
  {
    id: "started",
    label: "When did it start?",
    kind: "choice",
    required: false,
    options: [
      { value: "today", label: "Today" },
      { value: "this_week", label: "This week" },
      { value: "after_change", label: "After a recent change to the CRM" },
      { value: "always", label: "It has always been like this" },
      { value: "unsure", label: "Not sure" },
    ],
  },
  {
    id: "example",
    label: "An example we can look at",
    help: "An invoice or ticket number, a date, or a resident's initials. Please do not paste medical details, a social security number or a bank account number.",
    placeholder: "e.g. invoice LLC01-INV-2026-0042, 28 Nov, resident E.T.",
    kind: "text",
    required: false,
  },
];

const MISSING_QUESTIONS = [
  {
    id: "goal",
    label: "What are you trying to get done?",
    help: "The job, not the feature. \"I need to know which residents owe money before I call them\" beats \"add a column\".",
    placeholder: "e.g. Each Friday I have to tell every care home whose birthday falls next week.",
    kind: "long",
    required: true,
    rows: 3,
  },
  {
    id: "today",
    label: "How do you do it today?",
    help: "Including \"I don't — it just does not get done\", which is itself the answer.",
    placeholder: "e.g. I open every resident one at a time and write the dates on paper.",
    kind: "long",
    required: true,
    rows: 3,
  },
  {
    id: "done",
    label: "What would 'done' look like to you?",
    help: "How you would check it worked. This becomes the list the change is tested against, so be concrete.",
    placeholder: "e.g. One screen listing next week's birthdays by care home, that I can print.",
    kind: "long",
    required: true,
    rows: 3,
  },
  {
    id: "who",
    label: "Who else needs this, and how often?",
    placeholder: "e.g. The two resident services coordinators, every Monday.",
    kind: "text",
    required: false,
  },
];

const HOW_TO_QUESTIONS = [
  {
    id: "goal",
    label: "What are you trying to get done?",
    help: "Describe the outcome you want, not the button you are hunting for.",
    placeholder: "e.g. Add a lead for someone who used to live with us and moved out last year.",
    kind: "long",
    required: true,
    rows: 3,
  },
  {
    id: "tried",
    label: "What have you tried, and what happened?",
    help: "Where you got stuck, and any message you saw. If the CRM stopped you, say exactly what it said.",
    placeholder: 'e.g. New Lead, typed her name and date of birth, and it says "a person with this name already exists".',
    kind: "long",
    required: true,
    rows: 3,
  },
];

const DATA_QUESTIONS = [
  {
    id: "record",
    label: "Which record is wrong?",
    help: "What kind, and which one — by number, or initials for a person. Please do not paste medical details, a social security number or a bank account number.",
    placeholder: "e.g. invoice LLC01-INV-2026-0042 / the 28 Nov timecard for J.A.",
    kind: "text",
    required: true,
  },
  {
    id: "wrong",
    label: "What does it say now, and what should it say?",
    help: "Both halves. Without the second one nobody can tell a correction from a new mistake.",
    placeholder: "e.g. It shows paid by ACH. It was really paid by check number 1041 on 31 Oct.",
    kind: "long",
    required: true,
    rows: 3,
  },
  {
    id: "cause",
    label: "Any idea how it got that way?",
    placeholder: "e.g. I picked the wrong method when I recorded it.",
    kind: "text",
    required: false,
  },
];

const FRICTION_QUESTIONS = [
  {
    id: "task",
    label: "Which task is painful, and how often do you do it?",
    placeholder: "e.g. Recording 40 caregiver payouts every other Friday.",
    kind: "long",
    required: true,
    rows: 3,
  },
  {
    id: "pain",
    label: "What makes it hard?",
    help: "Clicks, waiting, re-typing, or something that is easy to get wrong.",
    placeholder: "e.g. Every payout takes six clicks and I have to retype the home each time.",
    kind: "long",
    required: true,
    rows: 3,
  },
  {
    id: "better",
    label: "What would make it better?",
    help: "Your idea is useful even if it turns out not to be the answer.",
    placeholder: "e.g. Let me tick several people and record one payout run.",
    kind: "long",
    required: true,
    rows: 3,
  },
];

const BY_TYPE = {
  broken: BROKEN_QUESTIONS,
  missing: MISSING_QUESTIONS,
  how_to: HOW_TO_QUESTIONS,
  data: DATA_QUESTIONS,
  friction: FRICTION_QUESTIONS,
};

/** The questions to ask for a request type, common ones first. Empty until a type is picked. */
export function questionsFor(requestType) {
  const specific = BY_TYPE[requestType];
  if (!specific) return [];
  return [...COMMON_QUESTIONS, ...specific];
}

/** Every question id this module can ever ask (for tests and for rendering stored answers). */
export function allQuestionIds() {
  const ids = new Set();
  for (const type of REQUEST_TYPE_VALUES) {
    for (const q of questionsFor(type)) ids.add(q.id);
  }
  return [...ids];
}

function answerText(answers, id) {
  return String(answers?.[id] ?? "").trim();
}

function optionLabel(question, value) {
  return question.options?.find((o) => o.value === value)?.label || value;
}

/**
 * What is still missing, per question. Returns a map of question id → the
 * single sentence to show under that field, plus the overall verdict.
 *
 * The messages are deliberately specific ("18 more characters") rather than
 * "invalid": a reporter who is told what is wrong fixes it, and one who is told
 * "required" pads the box.
 */
export function validateIntake({ requestType, answers } = {}) {
  const problems = {};
  if (!REQUEST_TYPE_VALUES.includes(requestType)) {
    return {
      ok: false,
      requestTypeMissing: true,
      problems,
      totalChars: 0,
      answeredRequired: 0,
      totalRequired: 0,
      summary: "Pick what kind of request this is.",
    };
  }

  const questions = questionsFor(requestType);
  const required = questions.filter((q) => q.required);
  let totalChars = 0;
  let answeredRequired = 0;

  for (const q of questions) {
    const text = answerText(answers, q.id);
    if (q.kind === "choice") {
      if (text) totalChars += 0;
      if (q.required && !text) {
        problems[q.id] = "Pick one.";
      } else if (q.required) {
        answeredRequired += 1;
      }
      continue;
    }

    if (q.kind === "long") totalChars += text.length;
    else if (text && !isFiller(text)) totalChars += text.length;

    if (!q.required) {
      // An optional answer still has to be a real one if it is filled in at
      // all, otherwise "n/a" lands in the agent's context as if it meant
      // something.
      if (text && isFiller(text)) problems[q.id] = "This reads as a non-answer — leave it blank instead.";
      continue;
    }

    if (!text) {
      problems[q.id] = "Please answer this one.";
      continue;
    }
    if (isFiller(text)) {
      problems[q.id] = "This reads as a non-answer. A sentence in your own words is enough.";
      continue;
    }
    if (q.kind === "long" && text.length < MIN_ANSWER_CHARS) {
      problems[q.id] = `${MIN_ANSWER_CHARS - text.length} more character${MIN_ANSWER_CHARS - text.length === 1 ? "" : "s"} — one short sentence.`;
      continue;
    }
    answeredRequired += 1;
  }

  const shortOverall = totalChars < MIN_TOTAL_CHARS;
  const ok = Object.keys(problems).length === 0 && !shortOverall;

  let summary;
  if (ok) summary = "Ready to submit.";
  else if (Object.keys(problems).length > 0) {
    const n = Object.keys(problems).length;
    summary = `${n} question${n === 1 ? "" : "s"} still ${n === 1 ? "needs" : "need"} an answer.`;
  } else {
    summary = `A little more detail, please — about ${MIN_TOTAL_CHARS - totalChars} more characters across your answers.`;
  }

  return {
    ok,
    requestTypeMissing: false,
    problems,
    totalChars,
    answeredRequired,
    totalRequired: required.length,
    shortOverall,
    summary,
  };
}

/**
 * The answers as the stable markdown block that goes into
 * `support_ticket.description`. This is the text the AI Developer reads, so it
 * is written for a reader who has only this: every question is restated, and an
 * unanswered optional question is left out rather than printed empty.
 *
 * `extra` is the reporter's free "anything else" note, appended verbatim.
 */
export function renderIntakeDescription({ requestType, answers, extra } = {}) {
  const questions = questionsFor(requestType);
  const lines = [`**Request type:** ${requestTypeLabel(requestType)}`, ""];

  for (const q of questions) {
    const text = answerText(answers, q.id);
    if (!text) continue;
    const value = q.kind === "choice" ? optionLabel(q, text) : text;
    lines.push(`**${q.label}**`, "", value, "");
  }

  const note = String(extra || "").trim();
  if (note) lines.push("**Anything else**", "", note, "");

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * The machine-readable record, stored under the existing client-owned
 * `page_context.intake`. Only answered questions are kept, and only question
 * ids this module defines - a stray key from a stale form never reaches the
 * row.
 */
export function buildIntakeRecord({ requestType, answers, extra } = {}) {
  if (!REQUEST_TYPE_VALUES.includes(requestType)) return null;
  const kept = {};
  for (const q of questionsFor(requestType)) {
    const text = answerText(answers, q.id);
    if (text) kept[q.id] = text;
  }
  const note = String(extra || "").trim();
  return {
    version: INTAKE_VERSION,
    request_type: requestType,
    answers: kept,
    ...(note ? { extra: note } : {}),
  };
}

/**
 * A first guess at the ticket category from the request type and the screen
 * the reporter named. Only ever a PREFILL - the reporter can change it, and
 * nothing downstream treats it as authoritative.
 */
export function suggestCategory({ requestType, where } = {}) {
  if (requestType === "missing" || requestType === "friction") return "feature_request";
  if (requestType === "data") return "data_correction";
  const w = String(where || "").toLowerCase();
  const map = [
    [/invoice|billing|statement|collection|payer|a\/?r\b/, "billing_invoicing"],
    [/schedul|shift|board/, "scheduler"],
    [/timecard|timesheet|payout|payroll|staff|caregiver|1099/, "workforce_payroll"],
    [/resident|hold|discharge|assignment|bed|room/, "residents"],
    [/lead|pipeline|placement|tour|assessment/, "placement"],
    [/bank|transaction|reconcil|deposit|check register/, "bank_reconciliation"],
    [/login|sign ?in|password|access|permission|role/, "login_access"],
  ];
  for (const [re, category] of map) if (re.test(w)) return category;
  return "";
}

/**
 * Turn the route the reporter came from into a sentence for the "where" box.
 * Best-effort prefill only; an unrecognised path yields "" rather than a guess.
 */
export function prefillWhere(referrerPath) {
  const raw = String(referrerPath || "").trim();
  if (!raw) return "";
  let path = raw;
  try {
    if (/^https?:\/\//i.test(raw)) path = new URL(raw).pathname;
  } catch {
    return "";
  }
  path = path.split("?")[0].split("#")[0];
  if (!path.startsWith("/")) return "";
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) return "Dashboard";
  // Drop ids and other opaque segments: they are not a screen name, and a
  // resident id in the description is worse than no prefill.
  const words = segments
    .filter((s) => !/^[0-9a-f-]{8,}$/i.test(s) && !/^\d+$/.test(s))
    .map((s) => s.replace(/[-_]+/g, " ").trim())
    .filter(Boolean);
  if (words.length === 0) return "";
  return words.join(" → ");
}
