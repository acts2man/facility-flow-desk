// Rules for the placement first-week check (the home's check of a new resident against Placement's assessment).
// The database (placement_first_week_save) enforces the same rules; these only decide what the screen allows.
// Nothing here holds, reduces or cancels a payout: a "does not match" check only flags the payout for review.

export const FINDINGS = [
  { value: "matches", label: "Matches" },
  { value: "differs", label: "Different" },
  { value: "not_seen", label: "Not seen yet" },
];

export const OVERALL = [
  { value: "matches", label: "Matches what Placement described" },
  { value: "does_not_match", label: "Does not match" },
];

/** One answer per item, blank. */
export function blankAnswers(items) {
  return Object.fromEntries((items || []).map((i) => [i.key, { finding: "", note: "" }]));
}

/** The first problem that stops a save, or null. Same order and wording as the database. */
export function saveBlocker(items, answers, overall, comments) {
  let differs = 0;
  for (const it of items || []) {
    const a = answers?.[it.key] || {};
    if (!FINDINGS.some((f) => f.value === a.finding)) return `Answer every item: ${it.label}.`;
    if (a.finding === "differs") {
      differs += 1;
      if (String(a.note || "").trim().length < 5) return `Say what is different for: ${it.label}.`;
    }
  }
  if (!OVERALL.some((o) => o.value === overall)) return "Choose whether the resident matches what Placement described.";
  if (overall === "does_not_match" && String(comments || "").trim().length < 10) {
    return "Say what does not match what Placement described.";
  }
  if (overall === "matches" && differs > 0) {
    return 'Some items are marked different. Choose "Does not match", or change those items.';
  }
  return null;
}

/** The payload the save function takes. */
export function answersPayload(items, answers) {
  return (items || []).map((it) => ({
    key: it.key,
    finding: answers?.[it.key]?.finding || null,
    note: String(answers?.[it.key]?.note || "").trim() || null,
  }));
}

/** Badge for the Placement Payouts page, from placement_first_week_flags(). */
export function homeCheckBadge(flag) {
  if (!flag) return null;
  if (flag.state === "does_not_match") {
    if (flag.review_decision === "pay") return { tone: "amber", text: "Home check: did not match · reviewed, pay" };
    if (flag.review_decision === "do_not_pay") return { tone: "red", text: "Home check: did not match · reviewed, do not pay" };
    return { tone: "red", text: "Home check: does not match · needs review" };
  }
  if (flag.state === "matches") return { tone: "green", text: "Home check: matches" };
  return { tone: "grey", text: "Home check: not done yet" };
}

/** The warning the Pay dialog shows. Never a blocker. */
export function homeCheckPayWarning(flag) {
  if (flag?.state !== "does_not_match") return null;
  if (flag.review_decision === "pay") return null;
  if (flag.review_decision === "do_not_pay") {
    return "The home's first-week check did not match Placement's assessment, and the review said do not pay.";
  }
  return "The home's first-week check did not match Placement's assessment. Review it on the resident's Assessments tab before paying.";
}

/** payout_id -> flag. */
export function flagsByPayout(rows) {
  return Object.fromEntries((rows || []).map((r) => [r.payout_id, r]));
}
