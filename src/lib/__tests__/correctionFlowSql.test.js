import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ERROR_FOUND_CLOSER_ROLES } from "@/lib/taskErrorFound";

// Drift guards for 20261116235043_possible_correction_confirm_flow.sql. The
// behaviour itself is proven by supabase/tests/task_flow/08_correction_behaviour.sql
// (scripts/verify-task-sql.sh).

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261116235043_possible_correction_confirm_flow.sql",
);
const sql = fs.readFileSync(MIGRATION, "utf8");

function fn(name) {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThan(-1);
  const end = sql.indexOf("$f$;", start);
  return sql.slice(start, end);
}

describe("can_close_error_found() matches canCloseErrorFound()", () => {
  it("checks exactly ERROR_FOUND_CLOSER_ROLES, on the primary AND the additional roles", () => {
    const body = fn("can_close_error_found");
    const lists = [...body.matchAll(/in \(([^)]*)\)/g)].map((m) =>
      [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort(),
    );
    expect(lists).toHaveLength(2);
    for (const l of lists) expect(l).toEqual([...ERROR_FOUND_CLOSER_ROLES].sort());
    expect(body).toMatch(/fa\.assigned_role/);
    expect(body).toMatch(/fa\.additional_roles/);
  });
});

describe("the fixer's task never points back at the report", () => {
  it("is inserted with source_entity_id NULL and the report-side link holds the id", () => {
    const body = fn("confirm_possible_correction");
    expect(body).toMatch(/'error_found_report', null, v_now\)/);
    expect(body).toMatch(/error_correction_task_id = v_new/);
    expect(sql).toMatch(/task_correction_no_report_pointer_check/);
  });

  it("copies nothing from the report but resident and home", () => {
    const body = fn("confirm_possible_correction");
    const insert = body.slice(body.indexOf("insert into public.task ("), body.indexOf("returning id into v_new"));
    const fromReport = [...insert.matchAll(/v_report\.([a-z_]+)/g)].map((m) => m[1]).sort();
    expect(fromReport).toEqual(["facility_id", "resident_id"]);
  });

  it("rebuilds attachments with uploaded_by stripped", () => {
    const body = fn("error_correction_attachments");
    expect(body).toMatch(/'uploaded_by', null/);
  });
});

describe("the reporter's timeline reads the same for both outcomes", () => {
  it("both functions close the report with the identical line", () => {
    for (const name of ["confirm_possible_correction", "decide_not_an_error"]) {
      expect(fn(name)).toMatch(/'approved', 'pending', 'approved', v_uid, 'error closed'\)/);
    }
  });

  it("the outcome line starts with the prefix the timeline hides from non-closers", () => {
    for (const name of ["confirm_possible_correction", "decide_not_an_error"]) {
      expect(fn(name)).toMatch(/'review outcome ' \|\| v_prev/);
    }
  });
});
