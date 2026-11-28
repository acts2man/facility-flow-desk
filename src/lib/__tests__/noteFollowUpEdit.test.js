// Editing a note's open follow-up (due date + assignee) from the note edit box,
// and the follow-up date display fix (a plain date shows as stored, never a day
// early in Pacific). Pins 20261017160606_note_edit_with_follow_up.sql.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { formatPlainDate } from "@/lib/dateLA";
import {
  SELF_ASSIGNEE, assigneeValueFor, parseAssigneeValue, roleAssigneeValue,
} from "@/lib/followUpAssignment";

const ROOT = process.cwd();
const sql = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261017160606_note_edit_with_follow_up.sql"),
  "utf8",
);
const code = sql.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");

describe("formatPlainDate", () => {
  it("shows the stored day, not the day before", () => {
    expect(formatPlainDate("2026-10-19")).toBe("Oct 19");
    expect(formatPlainDate("2026-10-19", "MMM d, yyyy")).toBe("Oct 19, 2026");
    expect(formatPlainDate("2026-01-01")).toBe("Jan 1");
    expect(formatPlainDate("2026-12-31T00:00:00Z")).toBe("Dec 31");
  });
  it("returns null for anything that isn't a date", () => {
    expect(formatPlainDate(null)).toBeNull();
    expect(formatPlainDate("")).toBeNull();
    expect(formatPlainDate("2026-13-01")).toBeNull();
  });
});

describe("assigneeValueFor (inverse of parseAssigneeValue)", () => {
  const me = "11111111-1111-1111-1111-111111111111";
  const other = "22222222-2222-2222-2222-222222222222";
  it("maps each kind of assignee to its dropdown value", () => {
    expect(assigneeValueFor({ assigned_to_user_id: me }, me)).toBe(SELF_ASSIGNEE);
    expect(assigneeValueFor({ assigned_to_user_id: other }, me)).toBe(other);
    expect(assigneeValueFor({ assigned_to_role: "billing" }, me)).toBe(roleAssigneeValue("billing"));
    expect(assigneeValueFor({}, me)).toBe("");
    expect(assigneeValueFor(null, me)).toBe("");
  });
  it("round-trips through parseAssigneeValue", () => {
    for (const fu of [
      { assigned_to_user_id: me, assigned_to_role: null },
      { assigned_to_user_id: other, assigned_to_role: null },
      { assigned_to_user_id: null, assigned_to_role: "home_director" },
    ]) {
      expect(parseAssigneeValue(assigneeValueFor(fu, me), me)).toEqual(fu);
    }
  });
});

describe("note_edit_with_follow_up migration", () => {
  it("uses exactly note_edit's gate", () => {
    expect(code).toContain("if n.author_user_id = v_uid and now() - n.created_at <= interval '24 hours' then v_ok := true; end if;");
    expect(code).toContain("if v_role in ('app_manager','executive_director','admin','accounting_manager') then v_ok := true; end if;");
    expect(code).not.toMatch(/security\s+definer/i);
  });
  it("edits only an open follow-up of this note, with a date and exactly one assignee", () => {
    expect(code).toContain("where id = p_follow_up_id and note_id = p_note_id");
    expect(code).toContain("'follow_up_not_open'");
    expect(code).toContain("if p_due_date is null then return jsonb_build_object('error','empty_due_date')");
    expect(code).toContain("if (p_assigned_to_user_id is null) = (v_new_role is null) then");
  });
  it("records old + new date and assignee in snooze_history without touching snooze_count", () => {
    for (const k of ["'previous_due_date'", "'previous_assignee_user_id'", "'previous_assignee_role'",
      "'new_due_date'", "'new_assignee_user_id'", "'new_assignee_role'", "'event_type', 'edited'"]) {
      expect(code).toContain(k);
    }
    expect(code).not.toMatch(/snooze_count\s*=/);
  });
  it("writes no task, alert, email or audit_log row and leaves the RLS policies alone", () => {
    expect(code).not.toMatch(/\b(insert\s+into|update)\s+(public\.)?(task|system_alert|resident_alert|audit_log)\b/i);
    expect(code).not.toMatch(/\bpolicy\b/i);
  });
  it("is callable by authenticated only and reloads the schema cache", () => {
    expect(code).toMatch(/revoke all on function public\.note_edit_with_follow_up\([^)]*\) from public, anon;/);
    expect(code).toMatch(/grant execute on function public\.note_edit_with_follow_up\([^)]*\) to authenticated;/);
    expect(code.trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
});
