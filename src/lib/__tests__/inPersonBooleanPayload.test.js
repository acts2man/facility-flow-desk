import { describe, it, expect } from "vitest";
import {
  buildInPersonPayload, IN_PERSON_BOOLEAN_KEYS, toBooleanOrNull,
} from "@/lib/assessmentLeadFacts";

// Full Assessment save: "invalid input syntax for type boolean: """ (2026-11-30).
// A blank yes/no answer must never reach a boolean column as "".
describe("Full Assessment boolean columns", () => {
  it("turns every unanswered boolean into null, never an empty string", () => {
    const blank = Object.fromEntries(IN_PERSON_BOOLEAN_KEYS.map((k) => [k, ""]));
    const payload = buildInPersonPayload({ ...blank, recommendation: "Yes" });
    for (const k of IN_PERSON_BOOLEAN_KEYS) expect(payload[k]).toBeNull();
    expect(payload.recommendation).toBe("Yes");
  });

  it("maps Yes / No strings and real booleans to real booleans", () => {
    const payload = buildInPersonPayload({
      has_vehicle: "Yes", owns_cell_phone: "No", dialysis: true, smoking: false,
      fall_history: "Yes", oxygen_self_managed: "N/A",
    });
    expect(payload.has_vehicle).toBe(true);
    expect(payload.owns_cell_phone).toBe(false);
    expect(payload.dialysis).toBe(true);
    expect(payload.smoking).toBe(false);
    expect(payload.fall_history).toBe(true);
    expect(payload.oxygen_self_managed).toBeNull();
  });

  it("does not add a boolean column the form did not send", () => {
    const payload = buildInPersonPayload({ recommendation: "Yes" });
    expect("has_vehicle" in payload).toBe(false);
  });

  it("still leaves the parked columns out", () => {
    const payload = buildInPersonPayload({ internal_placement_member: "x", has_vehicle: "" });
    expect("internal_placement_member" in payload).toBe(false);
  });

  it("toBooleanOrNull handles undefined and blank", () => {
    expect(toBooleanOrNull(undefined)).toBeNull();
    expect(toBooleanOrNull("")).toBeNull();
  });
});
