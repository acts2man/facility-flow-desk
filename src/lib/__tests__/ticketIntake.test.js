import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  INTAKE_VERSION,
  MIN_ANSWER_CHARS,
  MIN_TOTAL_CHARS,
  REQUEST_TYPES,
  REQUEST_TYPE_VALUES,
  requestTypeLabel,
  questionsFor,
  allQuestionIds,
  isFiller,
  validateIntake,
  renderIntakeDescription,
  buildIntakeRecord,
  suggestCategory,
  prefillWhere,
} from "../ticketIntake";
import { TICKET_CATEGORIES } from "@/components/support/supportConstants";

const ROOT = path.resolve(__dirname, "../..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// A complete, honest answer set per request type, used as the baseline that
// every "missing X fails" case starts from.
const GOOD = {
  broken: {
    where: "Check Register → Record Payment",
    steps: "1. Open the Check Register\n2. Click Record Payment\n3. Pick Chase 2327\n4. Click Save",
    actual: 'Nothing saves and a red box says "Could not save payment".',
    expected: "The payment should save and appear in the register with today's date.",
    frequency: "always",
  },
  missing: {
    where: "Residents → Reports",
    goal: "Every Friday I must tell each care home whose birthday falls next week.",
    today: "I open every resident one at a time and write the dates down on paper.",
    done: "One screen listing next week's birthdays grouped by care home, that I can print.",
  },
  how_to: {
    where: "Pipeline → New Lead",
    goal: "Add a lead for somebody who used to live with us and moved out last year.",
    tried: 'Typed her name and date of birth and it says a person with this name already exists.',
  },
  data: {
    where: "Payments → History",
    record: "The 31 Oct payout for T.W., payment reference 1041",
    wrong: "It shows paid by ACH. It was really paid by live check number 1041 on 31 Oct.",
  },
  friction: {
    where: "Payout Runs",
    task: "Recording about forty caregiver payouts every other Friday.",
    pain: "Each payout takes six clicks and I retype the care home every single time.",
    better: "Let me tick several people at once and record one payout run for them.",
  },
};

describe("request types", () => {
  it("every type has a value, a label and a hint, and the values are unique", () => {
    expect(REQUEST_TYPES.length).toBeGreaterThanOrEqual(5);
    for (const t of REQUEST_TYPES) {
      expect(t.value).toMatch(/^[a-z_]+$/);
      expect(t.label.length).toBeGreaterThan(5);
      expect(t.hint.length).toBeGreaterThan(10);
    }
    expect(new Set(REQUEST_TYPE_VALUES).size).toBe(REQUEST_TYPES.length);
  });

  it("the first fork is broken vs missing — the two that change everything downstream", () => {
    expect(REQUEST_TYPE_VALUES[0]).toBe("broken");
    expect(REQUEST_TYPE_VALUES[1]).toBe("missing");
  });

  it("labels an unknown value rather than throwing", () => {
    expect(requestTypeLabel("nope")).toBe("nope");
    expect(requestTypeLabel(undefined)).toBe("—");
  });
});

describe("questionsFor", () => {
  it("asks nothing until a type is picked", () => {
    expect(questionsFor("")).toEqual([]);
    expect(questionsFor(undefined)).toEqual([]);
    expect(questionsFor("not-a-type")).toEqual([]);
  });

  it("every type asks where in the CRM first, and it is required", () => {
    for (const type of REQUEST_TYPE_VALUES) {
      const qs = questionsFor(type);
      expect(qs[0].id).toBe("where");
      expect(qs[0].required).toBe(true);
    }
  });

  it("keeps the set short enough that people fill it in", () => {
    for (const type of REQUEST_TYPE_VALUES) {
      const qs = questionsFor(type);
      expect(qs.length).toBeGreaterThanOrEqual(3);
      expect(qs.length).toBeLessThanOrEqual(7);
      expect(qs.filter((q) => q.required).length).toBeLessThanOrEqual(5);
    }
  });

  it("every question is well formed and ids are unique within a type", () => {
    for (const type of REQUEST_TYPE_VALUES) {
      const qs = questionsFor(type);
      expect(new Set(qs.map((q) => q.id)).size).toBe(qs.length);
      for (const q of qs) {
        expect(q.label).toMatch(/\S/);
        expect(["text", "long", "choice"]).toContain(q.kind);
        if (q.kind === "choice") {
          expect(Array.isArray(q.options)).toBe(true);
          expect(q.options.length).toBeGreaterThan(1);
        } else {
          expect(q.placeholder).toMatch(/\S/);
        }
      }
    }
  });

  it("a broken report asks for steps, what happened and what was expected", () => {
    const ids = questionsFor("broken").filter((q) => q.required).map((q) => q.id);
    expect(ids).toContain("steps");
    expect(ids).toContain("actual");
    expect(ids).toContain("expected");
  });

  it("a request for something new asks what 'done' looks like — the acceptance-criteria seed", () => {
    // Stage C refuses to implement an assessment with no acceptance criteria,
    // so this answer is the one that decides whether the work can ever be built.
    const ids = questionsFor("missing").filter((q) => q.required).map((q) => q.id);
    expect(ids).toContain("done");
    expect(ids).toContain("goal");
    expect(ids).toContain("today");
  });

  it("warns against pasting private data wherever an example is asked for", () => {
    const warned = [];
    for (const type of REQUEST_TYPE_VALUES) {
      for (const q of questionsFor(type)) {
        if (/social security|bank account/i.test(q.help || "")) warned.push(q.id);
      }
    }
    expect(warned).toContain("example");
    expect(warned).toContain("record");
  });
});

describe("isFiller", () => {
  it("catches the non-answers that make a ticket useless", () => {
    for (const t of ["", "  ", "idk", "I don't know", "n/a", "N/A.", "none", "see above",
                     "not sure", "???", "it doesn't work", "broken", "ASDF", "tbd", "fix it"]) {
      expect(isFiller(t), t).toBe(true);
    }
  });

  it("does not catch a real answer that happens to contain those words", () => {
    for (const t of [
      "I don't know which invoice it was, but it happened on Monday afternoon.",
      "It is broken when I pick the second bank account only.",
      "Not sure if it matters, but it only happens in Chrome on my laptop.",
      "None of the forty payouts saved.",
    ]) {
      expect(isFiller(t), t).toBe(false);
    }
  });
});

describe("validateIntake", () => {
  it("refuses before a request type is picked", () => {
    const v = validateIntake({ requestType: "", answers: {} });
    expect(v.ok).toBe(false);
    expect(v.requestTypeMissing).toBe(true);
    expect(v.summary).toMatch(/kind of request/i);
  });

  it("accepts a complete, honest answer set for every request type", () => {
    for (const type of REQUEST_TYPE_VALUES) {
      const v = validateIntake({ requestType: type, answers: GOOD[type] });
      expect(v.problems, type).toEqual({});
      expect(v.ok, `${type}: ${v.summary}`).toBe(true);
      expect(v.answeredRequired).toBe(v.totalRequired);
    }
  });

  it("names every missing required answer, per field", () => {
    for (const type of REQUEST_TYPE_VALUES) {
      const required = questionsFor(type).filter((q) => q.required);
      for (const q of required) {
        const answers = { ...GOOD[type] };
        delete answers[q.id];
        const v = validateIntake({ requestType: type, answers });
        expect(v.ok, `${type}/${q.id} should fail`).toBe(false);
        expect(v.problems[q.id], `${type}/${q.id}`).toMatch(/\S/);
      }
    }
  });

  it("a one-line ticket — the exact shape of the live ones — is refused", () => {
    // "PAYMENT METHOD" and "EDITH TSHIMANG" are real live tickets with no body.
    const v = validateIntake({ requestType: "broken", answers: { where: "Payments" } });
    expect(v.ok).toBe(false);
    expect(Object.keys(v.problems).length).toBeGreaterThanOrEqual(3);
  });

  it("filler in a required box is refused, however long the box is", () => {
    const v = validateIntake({
      requestType: "broken",
      answers: { ...GOOD.broken, expected: "see above" },
    });
    expect(v.ok).toBe(false);
    expect(v.problems.expected).toMatch(/non-answer/i);
  });

  it("filler in an OPTIONAL box is refused too — it reaches the agent as if it meant something", () => {
    const v = validateIntake({
      requestType: "broken",
      answers: { ...GOOD.broken, example: "n/a" },
    });
    expect(v.ok).toBe(false);
    expect(v.problems.example).toMatch(/leave it blank/i);
  });

  it("an optional box left genuinely blank is fine", () => {
    const v = validateIntake({ requestType: "broken", answers: { ...GOOD.broken, example: "   " } });
    expect(v.ok).toBe(true);
  });

  it("a too-short long answer says how many characters are missing, not just 'invalid'", () => {
    const short = "it broke today";
    expect(short.length).toBeLessThan(MIN_ANSWER_CHARS);
    const v = validateIntake({ requestType: "broken", answers: { ...GOOD.broken, actual: short } });
    expect(v.ok).toBe(false);
    expect(v.problems.actual).toMatch(new RegExp(`${MIN_ANSWER_CHARS - short.length} more character`));
  });

  it("a choice question needs a pick, never a character count", () => {
    const v = validateIntake({
      requestType: "broken",
      answers: { ...GOOD.broken, frequency: "" },
    });
    expect(v.problems.frequency).toBe("Pick one.");
  });

  it("three technically-valid fragments still do not add up to a paragraph", () => {
    const v = validateIntake({
      requestType: "how_to",
      answers: {
        where: "Pipeline",
        goal: "I want to add a lead",
        tried: "I clicked New Lead",
      },
    });
    expect(v.totalChars).toBeLessThan(MIN_TOTAL_CHARS);
    expect(v.ok).toBe(false);
    expect(v.shortOverall).toBe(true);
    expect(v.summary).toMatch(/more detail/i);
  });

  it("reports progress so the reporter can see how far along they are", () => {
    const v = validateIntake({ requestType: "broken", answers: { where: GOOD.broken.where } });
    expect(v.totalRequired).toBe(questionsFor("broken").filter((q) => q.required).length);
    expect(v.answeredRequired).toBe(1);
    expect(v.summary).toMatch(/still need/i);
  });

  it("extra keys the form does not ask for never make it pass or fail", () => {
    const v = validateIntake({
      requestType: "how_to",
      answers: { ...GOOD.how_to, leftover_from_other_type: "x" },
    });
    expect(v.ok).toBe(true);
  });
});

describe("renderIntakeDescription", () => {
  it("restates every answered question, so the text stands alone", () => {
    const text = renderIntakeDescription({ requestType: "broken", answers: GOOD.broken });
    expect(text).toContain("**Request type:** Something is broken or wrong");
    for (const q of questionsFor("broken")) {
      if (!GOOD.broken[q.id]) continue;
      expect(text).toContain(`**${q.label}**`);
    }
    expect(text).toContain(GOOD.broken.steps);
    expect(text).toContain(GOOD.broken.expected);
  });

  it("prints a choice answer's LABEL, not its stored code", () => {
    const text = renderIntakeDescription({ requestType: "broken", answers: GOOD.broken });
    expect(text).toContain("Every time");
    expect(text).not.toMatch(/^always$/m);
  });

  it("leaves an unanswered optional question out rather than printing it empty", () => {
    const text = renderIntakeDescription({ requestType: "broken", answers: GOOD.broken });
    expect(text).not.toContain("An example we can look at");
    expect(text).not.toContain("When did it start?");
  });

  it("appends the free note verbatim when there is one, and nothing when there is not", () => {
    const withNote = renderIntakeDescription({
      requestType: "how_to", answers: GOOD.how_to, extra: "She is coming back from the hospital Friday.",
    });
    expect(withNote).toContain("**Anything else**");
    expect(withNote).toContain("She is coming back from the hospital Friday.");

    const without = renderIntakeDescription({ requestType: "how_to", answers: GOOD.how_to, extra: "   " });
    expect(without).not.toContain("Anything else");
  });

  it("produces real substance for every type — this is all the agent gets", () => {
    for (const type of REQUEST_TYPE_VALUES) {
      const text = renderIntakeDescription({ requestType: type, answers: GOOD[type] });
      expect(text.length, type).toBeGreaterThan(200);
      expect(text).not.toMatch(/\n{3,}/);
      expect(text.endsWith("\n")).toBe(false);
    }
  });

  it("an unpicked type renders only the heading, never a crash", () => {
    expect(renderIntakeDescription({})).toContain("Request type");
    expect(renderIntakeDescription({ requestType: "nope", answers: null })).toContain("Request type");
  });
});

describe("buildIntakeRecord", () => {
  it("keeps the version, the type and only the questions that type asks", () => {
    const rec = buildIntakeRecord({
      requestType: "how_to",
      answers: { ...GOOD.how_to, steps: "leftover from the broken form" },
    });
    expect(rec.version).toBe(INTAKE_VERSION);
    expect(rec.request_type).toBe("how_to");
    expect(Object.keys(rec.answers).sort()).toEqual(["goal", "tried", "where"]);
    expect(rec.answers.steps).toBeUndefined();
  });

  it("drops blank answers and omits the note when there is none", () => {
    const rec = buildIntakeRecord({ requestType: "broken", answers: { ...GOOD.broken, example: "  " } });
    expect("example" in rec.answers).toBe(false);
    expect("extra" in rec).toBe(false);
  });

  it("is null without a valid type, so a half-filled form stores nothing", () => {
    expect(buildIntakeRecord({ requestType: "", answers: GOOD.broken })).toBeNull();
    expect(buildIntakeRecord({})).toBeNull();
  });

  it("every id it can store is one the module defines", () => {
    const known = new Set(allQuestionIds());
    for (const type of REQUEST_TYPE_VALUES) {
      for (const id of Object.keys(buildIntakeRecord({ requestType: type, answers: GOOD[type] }).answers)) {
        expect(known.has(id), id).toBe(true);
      }
    }
  });
});

describe("suggestCategory", () => {
  const valid = new Set(TICKET_CATEGORIES.map((c) => c.value));

  it("only ever suggests a category the select actually offers", () => {
    const cases = [
      { requestType: "missing" }, { requestType: "friction" }, { requestType: "data" },
      { requestType: "broken", where: "Check Register → Record Payment" },
      { requestType: "broken", where: "Scheduling board" },
      { requestType: "broken", where: "Timesheets" },
      { requestType: "broken", where: "a resident's hold" },
      { requestType: "broken", where: "Pipeline lead card" },
      { requestType: "broken", where: "Bank transactions" },
      { requestType: "broken", where: "I cannot sign in" },
    ];
    for (const c of cases) {
      const g = suggestCategory(c);
      expect(g, JSON.stringify(c)).not.toBe("");
      expect(valid.has(g), g).toBe(true);
    }
  });

  it("new work and friction read as a feature request; a wrong record as a data correction", () => {
    expect(suggestCategory({ requestType: "missing" })).toBe("feature_request");
    expect(suggestCategory({ requestType: "friction" })).toBe("feature_request");
    expect(suggestCategory({ requestType: "data" })).toBe("data_correction");
  });

  it("guesses nothing rather than wrongly when the screen says nothing recognisable", () => {
    expect(suggestCategory({ requestType: "broken", where: "somewhere" })).toBe("");
    expect(suggestCategory({})).toBe("");
  });
});

describe("prefillWhere", () => {
  it("turns a route into a readable screen name", () => {
    expect(prefillWhere("/check-register")).toBe("check register");
    expect(prefillWhere("/payout-statements")).toBe("payout statements");
    expect(prefillWhere("https://sacseniorcarecrm.com/weekly-insurance-check")).toBe("weekly insurance check");
    expect(prefillWhere("/")).toBe("Dashboard");
  });

  it("NEVER puts a record id in the box — that is personal data in a description", () => {
    const uuid = "c09acdda-5d4b-41c9-b225-ec7bcd7575ed";
    expect(prefillWhere(`/residents/${uuid}`)).toBe("residents");
    expect(prefillWhere(`/residents/${uuid}?tab=billing`)).toBe("residents");
    expect(prefillWhere("/leads/1042")).toBe("leads");
    for (const p of [`/residents/${uuid}`, "/leads/1042"]) {
      expect(prefillWhere(p)).not.toContain(uuid);
      expect(prefillWhere(p)).not.toMatch(/\d/);
    }
  });

  it("gives up quietly rather than guessing", () => {
    for (const p of ["", null, undefined, "not a url", "mailto:x@y.com", "/" + "0".repeat(40)]) {
      expect(prefillWhere(p)).toBe("");
    }
  });
});

describe("the form and the data layer actually use these rules", () => {
  it("NewTicketForm blocks submit on the validation, not just on the subject", () => {
    const src = read("src/components/support/NewTicketForm.jsx");
    expect(src).toContain("validateIntake");
    expect(src).toMatch(/canSubmit\s*=\s*subject\.trim\(\)\.length > 0 && validation\.ok/);
    expect(src).toContain("renderIntakeDescription");
    expect(src).toContain("buildIntakeRecord");
    // The old form let a ticket through with no description at all.
    expect(src).not.toMatch(/description: description\.trim\(\)/);
  });

  it("switching request type clears answers the new question set does not ask for", () => {
    const src = read("src/components/support/NewTicketForm.jsx");
    expect(src).toMatch(/setAnswers\(\(prev\) => \(prev\.where \? \{ where: prev\.where \} : \{\}\)\)/);
  });

  it("createTicket stores the structured record in the client-owned page_context", () => {
    const src = read("src/components/support/supportApi.js");
    expect(src).toMatch(/createTicket\(\{[^}]*intake[^}]*\}\)/);
    expect(src).toContain("...(intake ? { intake } : {})");
  });

  it("no migration and no new column are involved", () => {
    const api = read("src/components/support/supportApi.js");
    // The intake rides in page_context; nothing adds a support_ticket column.
    expect(api).not.toMatch(/intake_version|support_ticket.*add column/i);
  });
});
