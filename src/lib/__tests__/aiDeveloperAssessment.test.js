// What the assessment means on screen, and the one rule that matters: once an assessment exists, the old AI triage is history.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ASSESSMENT_CLASSIFICATIONS, ASSESSMENT_RECOMMENDATIONS, classificationLabel, recommendationLabel, diagnosisIsSuperseded, assessmentNextStep, assessmentSections } from "../aiDeveloperAssessment";

const ROOT = path.resolve(__dirname, "../../..");
const migration = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261118030000_ai_developer_ticket_assessment.sql"), "utf8");
const A = (over = {}) => ({ intent: "Enter a former resident as a lead", classification: "workflow_conflict", recommendation: "code_change",
  protected_area: false, confidence: "medium", acceptance_criteria: ["It succeeds for a discharged resident"], questions: [], ...over });

describe("the classifications and recommendations match the database exactly", () => {
  it("every classification the database allows has a label here, and none is invented", () => {
    const allowed = migration.match(/classification in\s*\n?\s*\('([^)]+)\)/)[1].split(",").map((s) => s.trim().replace(/'/g, "")).filter(Boolean);
    expect(allowed.sort()).toEqual(Object.keys(ASSESSMENT_CLASSIFICATIONS).sort());
  });
  it("every recommendation the database allows has a label here, and none is invented", () => {
    const allowed = migration.match(/recommendation in \('([^)]+)\)/)[1].split(",").map((s) => s.trim().replace(/'/g, "")).filter(Boolean);
    expect(allowed.sort()).toEqual(Object.keys(ASSESSMENT_RECOMMENDATIONS).sort());
  });
  it("a training request and a workflow conflict are different things, not one bucket", () => {
    expect(classificationLabel("training_request")).toBe("Training");
    expect(classificationLabel("workflow_conflict")).toBe("Workflow conflict");
    expect(ASSESSMENT_CLASSIFICATIONS.training_request.hint).toMatch(/already does this/);
    expect(ASSESSMENT_CLASSIFICATIONS.workflow_conflict.hint).toMatch(/contradict|blocks the real process/);
    expect(classificationLabel(null)).toBe("Not classified");
    expect(recommendationLabel("training_reply")).toBe("Reply to the reporter");
  });
});

describe("what supersedes what", () => {
  it("an assessment supersedes the legacy diagnosis; nothing else does", () => {
    expect(diagnosisIsSuperseded(A())).toBe(true);
    expect(diagnosisIsSuperseded(null)).toBe(false);
    expect(diagnosisIsSuperseded({})).toBe(false);
    expect(diagnosisIsSuperseded({ summary: "half an assessment" })).toBe(false);
  });
  it("the panel that renders the legacy triage says so, and the ticket keeps it", () => {
    const panel = fs.readFileSync(path.join(ROOT, "src/components/support/AiTriagePanel.jsx"), "utf8");
    expect(panel).toMatch(/diagnosisIsSuperseded/);
    expect(panel).toMatch(/superseded by the assessment/i);
    expect(panel).toMatch(/kept as history/i);
    expect(migration).not.toMatch(/update public\.support_ticket set ai_diagnosis/i);   // history is never overwritten
    expect(migration).not.toMatch(/delete from public\.support_ticket/i);
  });
});

describe("the next step a person has to take", () => {
  it("questions come first: an assessment that needs information asks for it", () => {
    expect(assessmentNextStep(A({ recommendation: "needs_info", questions: ["Which screen?"] }))).toMatchObject({ needsOwner: true });
    expect(assessmentNextStep(A({ recommendation: "needs_info", questions: ["Which screen?"] })).text).toMatch(/Answer the question/);
    expect(assessmentNextStep(A({ questions: ["a", "b"] })).text).toMatch(/the 2 questions/);
  });
  it("a protected area is always a person's decision", () => {
    const s = assessmentNextStep(A({ protected_area: true }));
    expect(s.needsOwner).toBe(true);
    expect(s.text).toMatch(/person decides whether anything is built/);
  });
  it("a plain code change counts its acceptance criteria and does not demand an owner unless confidence is low", () => {
    expect(assessmentNextStep(A())).toMatchObject({ needsOwner: false });
    expect(assessmentNextStep(A()).text).toMatch(/1 acceptance criterion/);
    expect(assessmentNextStep(A({ acceptance_criteria: ["a", "b"] })).text).toMatch(/2 acceptance criteria/);
    expect(assessmentNextStep(A({ confidence: "low" })).needsOwner).toBe(true);
  });
  it("training and no-action end with a person, and no assessment means no next step", () => {
    expect(assessmentNextStep(A({ recommendation: "training_reply" })).text).toMatch(/Reply to the reporter/);
    expect(assessmentNextStep(A({ recommendation: "no_action" })).text).toBe("Nothing to build.");
    expect(assessmentNextStep(null)).toBeNull();
  });
  it("the sections are ordered for a reader and empty ones are dropped", () => {
    const sections = assessmentSections(A({ requirements: ["r"], cross_module_risks: [], evidence: ["src/lib/x.js:12"] }));
    expect(sections.map(([label]) => label)).toEqual(["Requirements", "Acceptance criteria", "Evidence"]);
    expect(assessmentSections(null)).toEqual([]);
    expect(assessmentSections({})).toEqual([]);
  });
});

describe("the switch and the dispatcher are not the same thing", () => {
  it("the cron job is registered inactive, so the switch alone dispatches nothing", () => {
    expect(migration).toMatch(/cron\.schedule\('ai-dev-assess-tickets'/);
    expect(migration).toMatch(/cron\.alter_job\(v_jobid, active := false\)/);
    expect(migration).toMatch(/assess_enabled boolean not null default false/);
  });
  it("the dispatcher's token comes from Vault, never from this file", () => {
    expect(migration).toMatch(/vault\.decrypted_secrets where name = 'timesheet_cron_token'/);
    expect(migration).not.toMatch(/cron_token'\s*,\s*'[A-Za-z0-9+/=]{12,}/);
  });
  it("the edge function refuses to run without its token and never trusts a caller without it", () => {
    const fn = fs.readFileSync(path.join(ROOT, "supabase/functions/ai-dev-assess/index.ts"), "utf8");
    expect(fn).toMatch(/server_misconfigured_no_cron_token/);
    expect(fn).toMatch(/unauthorized/);
    expect(fn).not.toMatch(/ANTHROPIC|anthropic/);
  });
});
