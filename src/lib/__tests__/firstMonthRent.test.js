import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FIRST_MONTH_PAID_METHODS, needsFirstMonthAck, firstMonthAckMissing, firstMonthAmountText,
  firstMonthMethodPatch, firstMonthNoteBody,
} from "@/lib/firstMonthRent";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");

describe("first month's rent (private pay move-in)", () => {
  it("applies to a new private-pay move-in only", () => {
    expect(needsFirstMonthAck(true, {})).toBe(true);
    expect(needsFirstMonthAck(true, { activation_mode: "existing_resident_import" })).toBe(false);
    expect(needsFirstMonthAck(false, {})).toBe(false);
  });
  it("only the acknowledgement blocks; how it was paid never does", () => {
    expect(firstMonthAckMissing(true, {})).toBe(true);
    expect(firstMonthAckMissing(true, { first_month_ack: true })).toBe(false);
    expect(firstMonthAckMissing(true, { first_month_ack: true, first_month_paid_method: "" })).toBe(false);
    expect(firstMonthAckMissing(false, {})).toBe(false);
    expect(firstMonthAckMissing(true, { activation_mode: "existing_resident_import" })).toBe(false);
  });
  it("shows the rate as the amount when one is entered", () => {
    expect(firstMonthAmountText(4500)).toBe("$4,500.00");
    expect(firstMonthAmountText(0)).toBeNull();
    expect(firstMonthAmountText(undefined)).toBeNull();
  });
  it("a check number is kept only for a check", () => {
    expect(firstMonthMethodPatch("check")).toEqual({ first_month_paid_method: "check" });
    expect(firstMonthMethodPatch("credit_card")).toEqual({ first_month_paid_method: "credit_card", first_month_check_number: "" });
  });
  it("writes a note only when something was entered", () => {
    expect(firstMonthNoteBody({ first_month_ack: true })).toBeNull();
    expect(firstMonthNoteBody({ first_month_paid_method: "check", first_month_check_number: " 1042 " }))
      .toBe("First month's rent (activation wizard): paid by Check #1042.");
    expect(firstMonthNoteBody({ first_month_paid_method: "credit_card", first_month_paid_note: "at tour" }))
      .toBe("First month's rent (activation wizard): paid by Credit card. Note: at tour");
    expect(firstMonthNoteBody({ first_month_paid_note: "will pay Friday" }))
      .toBe("First month's rent (activation wizard): not marked as paid. Note: will pay Friday");
  });
  it("offers 'not paid yet' first", () => {
    expect(FIRST_MONTH_PAID_METHODS[0].value).toBe("");
  });
  it("the wizard no longer asks for a $500 deposit", () => {
    const steps = read("src/components/activation/ActivationSteps.jsx");
    const wiz = read("src/pages/ActivationWizard.jsx");
    expect(steps).not.toMatch(/\$500 Deposit/);
    expect(wiz).not.toMatch(/\$500 deposit/i);
    expect(wiz).toMatch(/firstMonthAckMissing\(aliasIsPrivatePay\(selectedAlias\), draft\)/);
    expect(wiz).not.toMatch(/deposit_collected/);
  });
});
