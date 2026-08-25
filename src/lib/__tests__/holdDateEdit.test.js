import { describe, it, expect } from "vitest";
import {
  validateHoldDates,
  buildHoldDateAuditEntries,
  isHoldFieldCorrection,
} from "../holdLogic";

// Staff enter holds after the fact, so hold_start is routinely wrong (the
// reported case: 08/21 entered for a resident who actually went out 08/14).
// These rules gate the correction path — a bad value is REFUSED, never clamped.
describe("validateHoldDates", () => {
  const NOW = new Date("2026-08-25T12:00:00Z");

  it("accepts a past hold start with no move-in date and no return", () => {
    const errors = validateHoldDates({ holdStart: "2026-08-14T09:00:00Z", now: NOW });
    expect(errors).toEqual({});
  });

  it("rejects a hold start in the future", () => {
    const errors = validateHoldDates({ holdStart: "2026-08-26T09:00:00Z", now: NOW });
    expect(errors.hold_start).toMatch(/future/i);
  });

  it("accepts a hold start one minute in the past", () => {
    const errors = validateHoldDates({ holdStart: "2026-08-25T11:59:00Z", now: NOW });
    expect(errors).toEqual({});
  });

  it("rejects a hold start before the resident's move-in date", () => {
    const errors = validateHoldDates({
      holdStart: "2026-08-13T09:00:00Z",
      moveInDate: "2026-08-14",
      now: NOW,
    });
    expect(errors.hold_start).toMatch(/move-in/i);
  });

  it("accepts a hold start ON the move-in day", () => {
    // move_in_date is a bare date, so any time on that Pacific day is legitimate.
    // 2026-08-14T20:00Z is 1pm Pacific on 08-14.
    const errors = validateHoldDates({
      holdStart: "2026-08-14T20:00:00Z",
      moveInDate: "2026-08-14",
      now: NOW,
    });
    expect(errors).toEqual({});
  });

  it("compares against the PACIFIC calendar day, not the UTC one", () => {
    // 2026-08-14T03:00Z is 8pm Pacific on 08-13 — before a 08-14 move-in.
    const errors = validateHoldDates({
      holdStart: "2026-08-14T03:00:00Z",
      moveInDate: "2026-08-14",
      now: NOW,
    });
    expect(errors.hold_start).toMatch(/move-in/i);
  });

  it("rejects a hold start at or after an existing hold end", () => {
    const errors = validateHoldDates({
      holdStart: "2026-08-20T09:00:00Z",
      holdEnd: "2026-08-18T09:00:00Z",
      now: NOW,
    });
    expect(errors.hold_end).toMatch(/after the hold start/i);
    expect(errors.hold_start).toMatch(/before the return/i);
  });

  it("rejects a hold end equal to the hold start", () => {
    const errors = validateHoldDates({
      holdStart: "2026-08-18T09:00:00Z",
      holdEnd: "2026-08-18T09:00:00Z",
      now: NOW,
    });
    expect(errors.hold_end).toBeTruthy();
  });

  it("accepts a returned hold whose start precedes its end", () => {
    const errors = validateHoldDates({
      holdStart: "2026-08-14T09:00:00Z",
      holdEnd: "2026-08-18T09:00:00Z",
      moveInDate: "2026-01-01",
      now: NOW,
    });
    expect(errors).toEqual({});
  });

  it("requires a hold start", () => {
    expect(validateHoldDates({ holdStart: "", now: NOW }).hold_start).toBeTruthy();
  });

  it("rejects an unparseable hold start rather than coercing it", () => {
    expect(validateHoldDates({ holdStart: "not-a-date", now: NOW }).hold_start).toMatch(/valid/i);
  });
});

describe("buildHoldDateAuditEntries", () => {
  const NOW = new Date("2026-08-25T19:04:00Z");

  it("records the corrected start with prior value, new value, author and time", () => {
    const entries = buildHoldDateAuditEntries({
      previous: { hold_start: "2026-08-21T16:00:00Z", hold_end: null },
      next: { hold_start: "2026-08-14T16:00:00Z" },
      changedBy: "esther@example.com",
      now: NOW,
    });
    expect(entries).toEqual([{
      field: "hold_start",
      old_value: "2026-08-21T16:00:00.000Z",
      new_value: "2026-08-14T16:00:00.000Z",
      changed_by: "esther@example.com",
      changed_at: "2026-08-25T19:04:00.000Z",
    }]);
  });

  it("emits nothing when neither date moved", () => {
    const entries = buildHoldDateAuditEntries({
      previous: { hold_start: "2026-08-14T16:00:00Z", hold_end: "2026-08-18T16:00:00Z" },
      next: { hold_start: "2026-08-14T16:00:00.000Z", hold_end: "2026-08-18T16:00:00.000Z" },
      changedBy: "esther@example.com",
      now: NOW,
    });
    expect(entries).toEqual([]);
  });

  it("emits one entry per field when both dates move", () => {
    const entries = buildHoldDateAuditEntries({
      previous: { hold_start: "2026-08-21T16:00:00Z", hold_end: "2026-08-24T16:00:00Z" },
      next: { hold_start: "2026-08-14T16:00:00Z", hold_end: "2026-08-23T16:00:00Z" },
      changedBy: "esther@example.com",
      now: NOW,
    });
    expect(entries.map(e => e.field)).toEqual(["hold_start", "hold_end"]);
  });

  it("ignores hold_end entirely when the caller does not offer it", () => {
    // An ACTIVE hold has no hold_end field in `next`; it must not be audited
    // as "changed to null".
    const entries = buildHoldDateAuditEntries({
      previous: { hold_start: "2026-08-21T16:00:00Z", hold_end: null },
      next: { hold_start: "2026-08-21T16:00:00Z" },
      changedBy: "esther@example.com",
      now: NOW,
    });
    expect(entries).toEqual([]);
  });

  it("falls back to 'unknown' when no author email is available", () => {
    const entries = buildHoldDateAuditEntries({
      previous: { hold_start: "2026-08-21T16:00:00Z" },
      next: { hold_start: "2026-08-14T16:00:00Z" },
      changedBy: null,
      now: NOW,
    });
    expect(entries[0].changed_by).toBe("unknown");
  });
});

describe("isHoldFieldCorrection", () => {
  it("distinguishes a correction entry from a reason transition", () => {
    expect(isHoldFieldCorrection({ field: "hold_start", old_value: null, new_value: null })).toBe(true);
    expect(isHoldFieldCorrection({ reason: "emergency_room", changed_at: "2026-08-14T16:00:00Z" })).toBe(false);
    expect(isHoldFieldCorrection(null)).toBe(false);
    expect(isHoldFieldCorrection(undefined)).toBe(false);
  });
});
