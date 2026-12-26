import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});
vi.mock("@/api/base44Client", () => ({ base44: { entities: {}, auth: { me: async () => ({}) } } }));

// setCellAck ends in supabase.from('schedule_assignment').update(payload)...; capture
// the payload so the test can compare the columns the chip menu writes with the
// ones the dialog's Attendance box writes.
const updates = vi.hoisted(() => []);
vi.mock("@/lib/supabaseClient", () => {
  const chain = (payload) => ({
    eq: () => ({ select: () => ({ single: async () => ({ data: { id: "a1", ...payload }, error: null }) }) }),
  });
  return { supabase: { from: (table) => ({ update: (payload) => { updates.push({ table, payload }); return chain(payload); } }) } };
});

import {
  ackBadge, ackChipBadge, hasAttendanceState, attendanceEditable, attendanceMenuItems,
  needsInput, buildAttendanceWrite, noShowConfirmation, fmtServiceDate,
} from "@/lib/attendanceMenu";
import { setCellAck } from "@/lib/schedulingData";

const row = (o = {}) => ({ id: "a1", staff_id: "s1", service_date: "2026-11-17", ...o });
const caps = (o = {}) => ({ canManage: true, isAdmin: false, ...o });

describe("attendanceEditable — same rule the dialog's AttendancePanel uses", () => {
  // dialog: editable = caps.canManage && !(row.locked && !caps.isAdmin) && !cancelled,
  // and the panel only renders for a row with a staff_id.
  const dialogRule = (r, c) => !!(r.staff_id && !(r.status === "cancelled") && c.canManage && !(r.locked && !c.isAdmin));
  const rows = [
    row(), row({ locked: true }), row({ status: "cancelled" }), row({ staff_id: null }),
    row({ locked: true, status: "cancelled" }),
  ];
  const capsList = [caps(), caps({ isAdmin: true }), caps({ canManage: false }), caps({ canManage: false, isAdmin: true })];
  it("agrees with the dialog rule on every combination", () => {
    for (const r of rows) for (const c of capsList) expect(attendanceEditable(r, c)).toBe(dialogRule(r, c));
  });
  it("named cases", () => {
    expect(attendanceEditable(row(), caps())).toBe(true);
    expect(attendanceEditable(row(), caps({ canManage: false }))).toBe(false);
    expect(attendanceEditable(row({ locked: true }), caps())).toBe(false);
    expect(attendanceEditable(row({ locked: true }), caps({ isAdmin: true }))).toBe(true);
    expect(attendanceEditable(row({ status: "cancelled" }), caps({ isAdmin: true }))).toBe(false);
    expect(attendanceEditable(row({ staff_id: null }), caps())).toBe(false);
    expect(attendanceEditable(null, caps())).toBe(false);
    expect(attendanceEditable(row(), undefined)).toBe(false);
  });
});

describe("menu items", () => {
  it("lists the four choices; Clear only when a state is recorded", () => {
    expect(attendanceMenuItems(row()).map((i) => i.key)).toEqual(["confirmed", "late", "absent", "no_show"]);
    expect(attendanceMenuItems(row({ ack_status: "late" })).map((i) => i.key)).toContain("clear");
    expect(attendanceMenuItems(row({ exception_type: "no_call_no_show" })).map((i) => i.key)).toContain("clear");
  });
  it("only Late, Absent and No-call-no-show ask for input", () => {
    expect(["confirmed", "late", "absent", "no_show", "clear"].map(needsInput)).toEqual([false, true, true, true, false]);
  });
});

describe("buildAttendanceWrite", () => {
  it("builds the dialog's payloads and messages", () => {
    expect(buildAttendanceWrite("confirmed")).toEqual({ ok: true, payload: { ack_status: "confirmed" }, message: "Marked confirmed" });
    expect(buildAttendanceWrite("late", { arrival: " 07:45 " })).toEqual({
      ok: true, payload: { ack_status: "late", expected_arrival: "07:45" }, message: "Marked late",
    });
    expect(buildAttendanceWrite("absent", { reason: "Sick" })).toEqual({
      ok: true, payload: { ack_status: "absent", absence_reason: "Sick" }, message: "Marked absent",
    });
    expect(buildAttendanceWrite("no_show", { reason: "" })).toEqual({
      ok: true, payload: { ack_status: "no_show", absence_reason: "" }, message: "Marked no-call-no-show",
    });
    expect(buildAttendanceWrite("clear")).toEqual({ ok: true, payload: { ack_status: null }, message: "Attendance cleared" });
  });
  it("Late needs an arrival time; Absent needs a reason; no-show note is optional", () => {
    expect(buildAttendanceWrite("late", { arrival: "" }).ok).toBe(false);
    expect(buildAttendanceWrite("late", {}).ok).toBe(false);
    expect(buildAttendanceWrite("absent", { reason: "   " }).ok).toBe(false);
    expect(buildAttendanceWrite("absent", {}).ok).toBe(false);
    expect(buildAttendanceWrite("no_show", {}).ok).toBe(true);
    expect(buildAttendanceWrite("nope").ok).toBe(false);
  });
});

describe("the chip menu writes through setCellAck, same columns as the dialog", () => {
  beforeEach(() => { updates.length = 0; });
  const cols = (key, inputs) => updates.pop().payload;

  it("confirmed / late / absent / no_show / clear produce the documented column sets", async () => {
    await setCellAck("a1", buildAttendanceWrite("confirmed").payload);
    const c = updates.pop().payload;
    expect(c).toMatchObject({ ack_status: "confirmed", expected_arrival: null, absence_reason: null, exception_type: null, exception_reason: null });
    expect(c.ack_at).toBeTruthy();

    await setCellAck("a1", buildAttendanceWrite("late", { arrival: "08:15" }).payload);
    expect(updates.pop().payload).toMatchObject({ ack_status: "late", expected_arrival: "08:15", absence_reason: null, exception_type: null });

    await setCellAck("a1", buildAttendanceWrite("absent", { reason: "Sick" }).payload);
    expect(updates.pop().payload).toMatchObject({ ack_status: "absent", absence_reason: "Sick", expected_arrival: null, exception_type: null });

    await setCellAck("a1", buildAttendanceWrite("no_show", { reason: "No answer" }).payload);
    expect(updates.pop().payload).toMatchObject({ ack_status: null, ack_at: null, exception_type: "no_call_no_show", exception_reason: "No answer" });

    await setCellAck("a1", buildAttendanceWrite("clear").payload);
    expect(updates.pop().payload).toMatchObject({ ack_status: null, ack_at: null, expected_arrival: null, absence_reason: null, exception_type: null, exception_reason: null });
  });

  it("writes only schedule_assignment attendance columns — nothing about pay, timecards, links or billing", async () => {
    await setCellAck("a1", buildAttendanceWrite("late", { arrival: "08:15" }).payload);
    const { table, payload } = updates.pop();
    expect(table).toBe("schedule_assignment");
    const allowed = ["ack_status", "ack_at", "expected_arrival", "absence_reason", "exception_type", "exception_reason"];
    expect(Object.keys(payload).every((k) => allowed.includes(k))).toBe(true);
  });
});

describe("the dialog still builds its writes the way the builder does (drift guard)", () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), "src/components/scheduling/CellActionsDialog.jsx"), "utf8");
  it("AttendancePanel calls setCellAck with the same payload shapes", () => {
    expect(src).toContain('write({ ack_status: "confirmed" }, "Marked confirmed")');
    expect(src).toContain('write({ ack_status: "late", expected_arrival: fromTimeInput(arrival) }, "Marked late")');
    expect(src).toContain("{ ack_status: mode, absence_reason: reason }");
    expect(src).toContain('write({ ack_status: null }, "Attendance cleared")');
    expect(src).toContain("setCellAck(row.id, payload)");
  });
  it("the dialog takes ackBadge from the shared module instead of defining its own", () => {
    expect(src).toContain('import { ackBadge } from "@/lib/attendanceMenu"');
    expect(src).not.toMatch(/function ackBadge\(/);
  });
});

describe("chip badge stays consistent with ackBadge()", () => {
  it("no badge when nothing is recorded", () => {
    expect(hasAttendanceState(row())).toBe(false);
    expect(ackChipBadge(row())).toBeNull();
    expect(ackChipBadge(row({ ack_status: null }))).toBeNull();
  });
  it("same colour and wording source as ackBadge for every state", () => {
    const states = [
      row({ ack_status: "confirmed" }),
      row({ ack_status: "late", expected_arrival: "07:30:00" }),
      row({ ack_status: "late" }),
      row({ ack_status: "absent", absence_reason: "Sick" }),
      row({ exception_type: "no_call_no_show" }),
    ];
    for (const r of states) {
      const chip = ackChipBadge(r);
      expect(chip.cls).toBe(ackBadge(r).cls);
      expect(chip.title).toBe(`Attendance: ${ackBadge(r).label}`);
    }
    expect(ackChipBadge(states[1]).text).toBe("Late 07:30");
    expect(ackChipBadge(states[2]).text).toBe("Late");
    expect(ackChipBadge(states[3]).text).toBe("Absent");
    expect(ackChipBadge(states[4]).text).toBe("NCNS");
    expect(ackChipBadge(states[0]).text).toBe("Confirmed");
  });
  it("ackBadge keeps the wording the dialog showed before", () => {
    expect(ackBadge(row()).label).toBe("No response yet");
    expect(ackBadge(row({ ack_status: "late", expected_arrival: "07:30:00" })).label).toBe("Late — expected 07:30");
    expect(ackBadge(row({ ack_status: "absent", absence_reason: "Sick" })).label).toBe("Absent — Sick");
    expect(ackBadge(row({ exception_type: "no_call_no_show" })).label).toBe("No-call-no-show (office)");
  });
});

describe("no-call-no-show confirmation", () => {
  it("names the caregiver and the date", () => {
    const dateLabel = fmtServiceDate("2026-11-17");
    expect(dateLabel).toBe("Tue, Nov 17, 2026");
    const text = noShowConfirmation({ name: "Ana Reyes", dateLabel });
    expect(text).toContain("Ana Reyes");
    expect(text).toContain("Tue, Nov 17, 2026");
    expect(text).toContain("disciplinary");
  });
});
