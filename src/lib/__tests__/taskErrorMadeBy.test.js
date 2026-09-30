import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canCloseErrorFound,
  errorMadeByValue,
  errorMadeByDisplay,
  errorMadeByConfirmPatch,
  errorMadeByEditPatch,
  OPERATIONS_ROLE,
} from "@/lib/taskErrorFound";

// "Who made the error?" on Error Found reports — record-keeping only.
// The pure half lives here. The database half (the check constraint refusing
// the new columns on other task types, the confirmed pair, the FK) is proven
// against a real PostgreSQL by supabase/tests/task_flow/05_error_made_by_behaviour.sql
// via scripts/verify-task-sql.sh, which is not part of `npm test`.

const NOW = "2026-09-30T19:00:00.000Z";
const names = { "u-cara": "Cara Caregiver", "u-ben": "Ben Biller", "u-ops": "Nina Ops" };
const nameFor = (id) => names[id] || "Unknown";
const report = (extra = {}) => ({ id: "t1", task_type: "error_found", status: "pending", ...extra });

describe("made-by is optional", () => {
  it("blank / missing saves NULL, never an empty string", () => {
    expect(errorMadeByValue("")).toBeNull();
    expect(errorMadeByValue("   ")).toBeNull();
    expect(errorMadeByValue(undefined)).toBeNull();
    expect(errorMadeByValue(null)).toBeNull();
    expect(errorMadeByValue("u-cara")).toBe("u-cara");
  });

  it("displays 'Not specified' when nobody is named", () => {
    expect(errorMadeByDisplay(report(), nameFor)).toEqual({
      name: "Not specified", specified: false, confirmed: false, confirmedBy: null,
    });
  });

  it("tells the reporter's guess from an Operations confirmation", () => {
    expect(errorMadeByDisplay(report({ error_made_by: "u-cara" }), nameFor)).toMatchObject({
      name: "Cara Caregiver", specified: true, confirmed: false,
    });
    expect(
      errorMadeByDisplay(
        report({ error_made_by: "u-cara", error_made_by_confirmed_by: "u-ops", error_made_by_confirmed_at: NOW }),
        nameFor,
      ),
    ).toMatchObject({ name: "Cara Caregiver", confirmed: true, confirmedBy: "Nina Ops" });
  });
});

describe("only mayCloseErrors users can confirm", () => {
  it("the gate is canCloseErrorFound — Operations token or platform owner, not the exec tier", () => {
    expect(canCloseErrorFound("executive_director", [OPERATIONS_ROLE])).toBe(true);
    expect(canCloseErrorFound("app_manager", [])).toBe(true);
    expect(canCloseErrorFound("executive_director", [])).toBe(false);
    expect(canCloseErrorFound("caregiver", [])).toBe(false);
  });

  it("refuses the confirm write for anyone who may not close error reports", () => {
    expect(() =>
      errorMadeByConfirmPatch({ task: report(), madeBy: "u-cara", mayConfirm: false, confirmerId: "u-x", nowIso: NOW }),
    ).toThrow(/Only Operations/);
  });

  it("refuses to set it on anything but an Error Found report", () => {
    expect(() =>
      errorMadeByConfirmPatch({
        task: { id: "t2", task_type: "task" }, madeBy: "u-cara", mayConfirm: true, confirmerId: "u-ops", nowIso: NOW,
      }),
    ).toThrow(/Error Found/);
  });

  it("stamps confirmed_by/at, records old → new, and never touches status", () => {
    const { patch, detail } = errorMadeByConfirmPatch({
      task: report({ error_made_by: "u-cara" }),
      madeBy: "u-ben", mayConfirm: true, confirmerId: "u-ops", nowIso: NOW, nameFor,
    });
    expect(patch).toEqual({
      error_made_by: "u-ben",
      error_made_by_confirmed_by: "u-ops",
      error_made_by_confirmed_at: NOW,
    });
    expect(patch).not.toHaveProperty("status");
    expect(patch).not.toHaveProperty("error_closed_by");
    expect(detail).toBe("made by Cara Caregiver → Ben Biller (confirmed by Operations)");
  });

  it("can confirm the reporter's guess unchanged, or confirm 'not a person' as NULL", () => {
    const same = errorMadeByConfirmPatch({
      task: report({ error_made_by: "u-cara" }),
      madeBy: "u-cara", mayConfirm: true, confirmerId: "u-ops", nowIso: NOW, nameFor,
    });
    expect(same.patch.error_made_by).toBe("u-cara");
    expect(same.detail).toBe("made by Cara Caregiver (confirmed by Operations)");

    const none = errorMadeByConfirmPatch({
      task: report({ error_made_by: "u-cara" }),
      madeBy: "", mayConfirm: true, confirmerId: "u-ops", nowIso: NOW, nameFor,
    });
    expect(none.patch).toEqual({ error_made_by: null, error_made_by_confirmed_by: "u-ops", error_made_by_confirmed_at: NOW });
    expect(none.detail).toBe("made by Cara Caregiver → not specified (confirmed by Operations)");
  });
});

describe("Edit dialog", () => {
  it("returns null when unchanged and for non-error tasks", () => {
    expect(errorMadeByEditPatch({ task: report({ error_made_by: "u-cara" }), madeBy: "u-cara", mayConfirm: false, editorId: "u-r", nowIso: NOW })).toBeNull();
    expect(errorMadeByEditPatch({ task: report(), madeBy: "", mayConfirm: false, editorId: "u-r", nowIso: NOW })).toBeNull();
    expect(errorMadeByEditPatch({ task: { task_type: "task" }, madeBy: "u-cara", mayConfirm: true, editorId: "u-ops", nowIso: NOW })).toBeNull();
  });

  it("a reporter's change is a fresh guess and clears any earlier confirmation", () => {
    const r = errorMadeByEditPatch({
      task: report({ error_made_by: "u-cara", error_made_by_confirmed_by: "u-ops", error_made_by_confirmed_at: NOW }),
      madeBy: "u-ben", mayConfirm: false, editorId: "u-reporter", nowIso: NOW, nameFor,
    });
    expect(r.patch).toEqual({ error_made_by: "u-ben", error_made_by_confirmed_by: null, error_made_by_confirmed_at: null });
    expect(r.detail).toBe("made by Cara Caregiver → Ben Biller");
  });

  it("an Operations editor's change counts as a confirmation", () => {
    const r = errorMadeByEditPatch({
      task: report(), madeBy: "u-ben", mayConfirm: true, editorId: "u-ops", nowIso: NOW, nameFor,
    });
    expect(r.patch).toEqual({ error_made_by: "u-ben", error_made_by_confirmed_by: "u-ops", error_made_by_confirmed_at: NOW });
    expect(r.detail).toBe("made by not specified → Ben Biller (confirmed by Operations)");
  });
});

// ── Structural checks on the migration and the page ─────────────────────────
const MIGRATION = "20260930184519_task_error_made_by.sql";
const SQL = fs.readFileSync(path.join(process.cwd(), "supabase/migrations", MIGRATION), "utf8");
const CODE = SQL.replace(/--.*$/gm, "");
const PAGE = fs.readFileSync(path.join(process.cwd(), "src/pages/Tasks.jsx"), "utf8");

describe("the made-by migration", () => {
  it("has a unique version, later than the newest migration committed before it", () => {
    const files = fs.readdirSync(path.join(process.cwd(), "supabase/migrations")).filter((f) => f.endsWith(".sql"));
    expect(files.filter((f) => f.slice(0, 14) === MIGRATION.slice(0, 14))).toEqual([MIGRATION]);
    expect(MIGRATION.slice(0, 14) > "20260930182100").toBe(true);
  });

  it("adds the three nullable columns, the first two referencing user_profile", () => {
    expect(CODE).toMatch(/add column if not exists error_made_by\s+uuid references public\.user_profile\(id\);/);
    expect(CODE).toMatch(/add column if not exists error_made_by_confirmed_by uuid references public\.user_profile\(id\);/);
    expect(CODE).toMatch(/add column if not exists error_made_by_confirmed_at timestamptz;/);
    expect(CODE).not.toMatch(/not null/i);
  });

  it("extends task_error_fields_check so non-error tasks cannot carry them", () => {
    const check = CODE.slice(CODE.indexOf("add  constraint task_error_fields_check"));
    for (const col of ["error_made_by is null", "error_made_by_confirmed_by is null", "error_made_by_confirmed_at is null"]) {
      expect(check).toContain(col);
    }
    // The pre-existing clauses are kept.
    for (const col of ["error_what_wrong    is null", "error_what_affected is null", "error_corrected = false", "error_closed_by is null"]) {
      expect(check).toContain(col);
    }
  });

  it("does not touch visibility, RLS or v_task_metrics", () => {
    expect(CODE).not.toMatch(/can_see_task/i);
    expect(CODE).not.toMatch(/\bpolicy\b/i);
    expect(CODE).not.toMatch(/row level security/i);
    expect(CODE).not.toMatch(/v_task_metrics/i);
    expect(SQL.trimEnd().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
  });
});

describe("the Tasks page wiring", () => {
  it("saves the create value through errorMadeByValue (blank → NULL)", () => {
    expect(PAGE).toContain("error_made_by: errorMadeByValue(form.error_made_by)");
  });

  it("feeds the picker from visibleUsers, not assignableUsers, so caregivers can be picked", () => {
    expect(PAGE).toContain("errorMadeByUsers={visibleUsers}");
    expect(PAGE).toContain("madeByUsers={visibleUsers}");
    expect(PAGE).not.toMatch(/errorMadeByUsers=\{assignableUsers\}/);
    expect(PAGE).not.toMatch(/madeByUsers=\{assignableUsers\}/);
  });

  it("gates the confirm mutation on mayCloseErrors", () => {
    const start = PAGE.indexOf("const confirmMadeByMutation");
    const body = PAGE.slice(start, PAGE.indexOf("});", start));
    expect(body).toContain("mayConfirm: mayCloseErrors");
    expect(body).not.toContain("status:");
  });
});
