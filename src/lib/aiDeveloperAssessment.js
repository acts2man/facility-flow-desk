// The AI Developer's assessment of a support ticket: labels and the rule about what it supersedes. PURE - no network, no JSX.
//
// WHY THIS FILE EXISTS. The old AI triage (support_ticket.ai_diagnosis) guessed a classification from the ticket's wording with
// no knowledge of the code, and it had only one bucket - "user_question" - for everything that read like a question. TKT-01067
// ("How to add new lead when they was once a resident") landed there, when what actually happens is that the duplicate-person
// guard refuses the insert. The assessment is produced by a run that read the code and the schema, so once one exists it is the
// engineering evidence and the earlier diagnosis is history. The old diagnosis is never deleted: it is labelled.

export const ASSESSMENT_CLASSIFICATIONS = {
  bug: { label: "Bug", hint: "The CRM behaves other than designed.", cls: "bg-rose-100 text-rose-900 border-rose-300" },
  missing_feature: { label: "Missing feature", hint: "It works as built, but lacks what the reporter needs.", cls: "bg-violet-100 text-violet-900 border-violet-300" },
  data_problem: { label: "Data problem", hint: "The code is right; specific records are wrong.", cls: "bg-amber-100 text-amber-900 border-amber-300" },
  configuration_problem: { label: "Configuration", hint: "A setting, a role or a mapping is wrong.", cls: "bg-sky-100 text-sky-900 border-sky-300" },
  training_request: { label: "Training", hint: "The CRM already does this; the reporter needs to be shown how.", cls: "bg-emerald-100 text-emerald-900 border-emerald-300" },
  workflow_conflict: { label: "Workflow conflict", hint: "Two rules in the CRM contradict each other, or a guard blocks the real process.", cls: "bg-orange-100 text-orange-900 border-orange-300" },
  incomplete_requirements: { label: "Not yet decided", hint: "What is being asked for has not been decided yet.", cls: "bg-slate-100 text-slate-800 border-slate-300" },
  needs_info: { label: "Needs information", hint: "It cannot be assessed without an answer from the reporter.", cls: "bg-yellow-100 text-yellow-900 border-yellow-300" },
};

export const ASSESSMENT_RECOMMENDATIONS = {
  code_change: { label: "Code change", hint: "Engineering work, with acceptance criteria." },
  data_change: { label: "Data correction", hint: "Specific records must be corrected." },
  config_change: { label: "Configuration change", hint: "A setting or a role assignment." },
  training_reply: { label: "Reply to the reporter", hint: "Answer them; no change is needed." },
  needs_info: { label: "Ask the reporter", hint: "Questions must be answered first." },
  no_action: { label: "No action", hint: "Nothing should change." },
};

export const classificationLabel = (k) => ASSESSMENT_CLASSIFICATIONS[k]?.label ?? (k ? String(k).replace(/_/g, " ") : "Not classified");
export const recommendationLabel = (k) => ASSESSMENT_RECOMMENDATIONS[k]?.label ?? (k ? String(k).replace(/_/g, " ") : "No recommendation");

/** A ticket's legacy AI diagnosis is history - not engineering evidence - as soon as an assessment exists for its thread. */
export function diagnosisIsSuperseded(assessment) {
  return !!(assessment && typeof assessment === "object" && assessment.classification);
}

/**
 * What the assessment asks a person to do next, in one line, and whether that decision is theirs alone.
 * `needsOwner` is true whenever a person must decide: a protected area, a question for the reporter, or low confidence.
 */
export function assessmentNextStep(a) {
  if (!diagnosisIsSuperseded(a)) return null;
  const questions = Array.isArray(a.questions) ? a.questions.filter(Boolean) : [];
  if (a.recommendation === "needs_info" || questions.length) {
    return { text: `Answer ${questions.length === 1 ? "the question" : `the ${questions.length} questions`} below, then the assessment can be revised.`, needsOwner: true };
  }
  if (a.protected_area) {
    return { text: "Protected area: a person decides whether anything is built, and reviews every line of it.", needsOwner: true };
  }
  if (a.recommendation === "training_reply") return { text: "Reply to the reporter: the CRM already does this.", needsOwner: true };
  if (a.recommendation === "no_action") return { text: "Nothing to build.", needsOwner: true };
  if (a.recommendation === "code_change") {
    const n = Array.isArray(a.acceptance_criteria) ? a.acceptance_criteria.filter(Boolean).length : 0;
    return { text: `Engineering work with ${n} acceptance criteri${n === 1 ? "on" : "a"}; send it as an assignment when you are ready.`, needsOwner: a.confidence === "low" };
  }
  return { text: recommendationLabel(a.recommendation), needsOwner: true };
}

/** Rows for the assessment card, in the order a reader needs them. Empty lists are dropped. */
export function assessmentSections(a) {
  if (!a) return [];
  const list = (k) => (Array.isArray(a[k]) ? a[k].filter(Boolean) : []);
  return [
    ["Requirements", list("requirements")],
    ["Acceptance criteria", list("acceptance_criteria")],
    ["Cross-module risks", list("cross_module_risks")],
    ["Regression tests to keep passing", list("regression_tests")],
    ["Questions for the reporter", list("questions")],
    ["Evidence", list("evidence")],
  ].filter(([, items]) => items.length > 0);
}
