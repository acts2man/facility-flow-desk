import { describe, it, expect, vi } from "vitest";

// The module reads time_off through the Supabase client for fetchBlockingNotice.
// Nothing in these tests exercises that path, but the import must resolve.
vi.mock("@/lib/supabaseClient", () => ({ supabase: { from: () => ({}) } }));

import {
  isUnavailabilityBlock,
  isOverrideDenied,
  canOverrideUnavailability,
  isValidOverrideReason,
  attemptWithOverride,
  NO_PERMISSION_MESSAGE,
  MIN_REASON_LEN,
} from "@/lib/unavailabilityOverride";

// The exact shape PostgREST returns for the trigger's raise.
const blockErr = () => ({
  code: "23514",
  message:
    "Maria Santos is unavailable Aug 12 to Aug 14 (approved). To roster them on Aug 13 anyway, use Override on the scheduling board and enter a reason.",
});
const deniedErr = () => ({
  code: "42501",
  message:
    "You do not have permission to override an approved unavailability notice. A Team Lead, Home Director, or executive must place this shift.",
});

describe("isUnavailabilityBlock", () => {
  it("recognises the trigger's block", () => {
    expect(isUnavailabilityBlock(blockErr())).toBe(true);
  });

  it("does NOT claim the reason-length CHECK, which shares SQLSTATE 23514", () => {
    // chk_unavailability_override_reason fires with the same code but is not
    // something the override dialog can resolve — offering it would loop.
    expect(isUnavailabilityBlock({
      code: "23514",
      message: 'new row for relation "schedule_assignment" violates check constraint "chk_unavailability_override_reason"',
    })).toBe(false);
  });

  it("ignores unrelated failures", () => {
    expect(isUnavailabilityBlock({ code: "23505", message: "duplicate key value" })).toBe(false);
    expect(isUnavailabilityBlock(null)).toBe(false);
  });
});

describe("isOverrideDenied", () => {
  it("recognises 42501", () => {
    expect(isOverrideDenied(deniedErr())).toBe(true);
  });

  it("falls back to the raise text when the SQLSTATE is missing", () => {
    expect(isOverrideDenied({ message: "You do not have permission to override an approved unavailability notice." })).toBe(true);
  });

  it("is false for the ordinary block", () => {
    expect(isOverrideDenied(blockErr())).toBe(false);
  });
});

describe("canOverrideUnavailability — mirrors can_override_unavailability()", () => {
  it("allows each functional role the SQL allows", () => {
    ["compliance_manager", "home_director", "executive_director", "app_manager"].forEach((role) => {
      expect(canOverrideUnavailability({ functionalRole: role })).toBe(true);
    });
  });

  it("allows the role when it is an ADDITIONAL role", () => {
    expect(canOverrideUnavailability({
      functionalRole: "caregiver",
      additionalRoles: ["home_director"],
    })).toBe(true);
  });

  it("allows the platform admin regardless of functional role", () => {
    expect(canOverrideUnavailability({ functionalRole: "caregiver", user: { role: "admin" } })).toBe(true);
    expect(canOverrideUnavailability({ user: { is_admin: true } })).toBe(true);
  });

  it("refuses roles the SQL does not list — including ones that CAN run the board", () => {
    // home_admin and accounting_manager are scheduling managers (permissions.js)
    // but are deliberately NOT override roles.
    ["home_admin", "accounting_manager", "office_manager", "caregiver", null].forEach((role) => {
      expect(canOverrideUnavailability({ functionalRole: role })).toBe(false);
    });
    expect(canOverrideUnavailability({})).toBe(false);
  });
});

describe("isValidOverrideReason", () => {
  it("enforces the table's 10-character floor on the TRIMMED value", () => {
    expect(isValidOverrideReason("too short")).toBe(false); // 9
    expect(isValidOverrideReason("            ")).toBe(false); // whitespace only
    expect(isValidOverrideReason("  she agreed  ")).toBe(true); // 10 trimmed
    expect(isValidOverrideReason("Spoke with her by phone")).toBe(true);
  });

  it("agrees with MIN_REASON_LEN exactly at the boundary", () => {
    expect(isValidOverrideReason("x".repeat(MIN_REASON_LEN - 1))).toBe(false);
    expect(isValidOverrideReason("x".repeat(MIN_REASON_LEN))).toBe(true);
  });
});

describe("attemptWithOverride", () => {
  const OK = { id: "row-1" };

  it("writes once and never prompts when nothing blocks it", async () => {
    const run = vi.fn().mockResolvedValue(OK);
    const requestOverride = vi.fn();
    const r = await attemptWithOverride({ run, canOverride: true, requestOverride });
    expect(r).toEqual({ ok: true, data: OK });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({});
    expect(requestOverride).not.toHaveBeenCalled();
  });

  it("retries with the override columns after the user confirms", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(blockErr())
      .mockResolvedValueOnce(OK);
    const r = await attemptWithOverride({
      run,
      canOverride: true,
      requestOverride: async () => "  She agreed on the phone this morning  ",
    });
    expect(r).toEqual({ ok: true, data: OK });
    expect(run).toHaveBeenCalledTimes(2);
    // The trigger stamps _by / _at / _time_off_id — a client that sent them could
    // mis-attribute an override, so they must never appear in the retry payload.
    expect(run).toHaveBeenLastCalledWith({
      unavailability_override: true,
      unavailability_override_reason: "She agreed on the phone this morning",
    });
  });

  it("writes NOTHING when the user backs out", async () => {
    const run = vi.fn().mockRejectedValue(blockErr());
    const r = await attemptWithOverride({
      run,
      canOverride: true,
      requestOverride: async () => null,
    });
    expect(r).toEqual({ ok: false, blocked: true });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("never opens the dialog for a user who may not override", async () => {
    const run = vi.fn().mockRejectedValue(blockErr());
    const requestOverride = vi.fn();
    const onDenied = vi.fn();
    const r = await attemptWithOverride({ run, canOverride: false, requestOverride, onDenied });
    expect(r).toEqual({ ok: false, blocked: true, denied: true });
    expect(requestOverride).not.toHaveBeenCalled();
    expect(onDenied).toHaveBeenCalledWith(NO_PERMISSION_MESSAGE);
  });

  it("reports the plain message on a 42501 from the first attempt", async () => {
    const run = vi.fn().mockRejectedValue(deniedErr());
    const requestOverride = vi.fn();
    const onDenied = vi.fn();
    const r = await attemptWithOverride({ run, canOverride: true, requestOverride, onDenied });
    expect(r).toEqual({ ok: false, denied: true });
    expect(requestOverride).not.toHaveBeenCalled();
    expect(onDenied).toHaveBeenCalledWith(NO_PERMISSION_MESSAGE);
  });

  it("reports the plain message when the RETRY is refused", async () => {
    // The client role mirror said yes; the database said no. The DB wins.
    const run = vi.fn()
      .mockRejectedValueOnce(blockErr())
      .mockRejectedValueOnce(deniedErr());
    const onDenied = vi.fn();
    const r = await attemptWithOverride({
      run,
      canOverride: true,
      requestOverride: async () => "Spoke with them directly",
      onDenied,
    });
    expect(r).toEqual({ ok: false, denied: true });
    expect(onDenied).toHaveBeenCalledWith(NO_PERMISSION_MESSAGE);
  });

  it("re-throws an unrelated error instead of swallowing it as a block", async () => {
    const run = vi.fn().mockRejectedValue({ code: "23505", message: "duplicate key value" });
    await expect(attemptWithOverride({ run, canOverride: true, requestOverride: vi.fn() }))
      .rejects.toMatchObject({ code: "23505" });
  });
});
