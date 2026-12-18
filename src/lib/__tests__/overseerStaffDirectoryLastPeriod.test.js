// Overseer schedule board: current AND last pay period (owner decision 2026-12-18).
// Pins migration 20261218134500: staff_directory's overseer rule 3 now starts one pay period earlier, nothing else changes.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const MIGS = path.resolve(__dirname, "../../../supabase/migrations");
const read = (suffix) => fs.readFileSync(path.join(MIGS, fs.readdirSync(MIGS).find((f) => f.endsWith(suffix))), "utf8");
const NEW = read("_overseer_staff_directory_last_pay_period.sql");
const OLD = read("_overseer_staff_directory_scope.sql");
const viewOf = (sql) => sql.slice(sql.indexOf("create or replace view public.staff_directory"), sql.indexOf("else true end;", sql.indexOf("create or replace view public.staff_directory")) + 14);

describe("20261218134500 staff_directory: last pay period for the overseer", () => {
  it("is the 20261204014000 view with ONLY rule 3's start moved back 14 days", () => {
    const oldView = viewOf(OLD);
    const newView = viewOf(NEW);
    expect(newView).not.toBe(oldView);
    const startOld = "::numeric / 14)::int * 14\n                                         from";
    const startNew = "::numeric / 14)::int * 14 - 14\n                                         from";
    expect(oldView.split(startOld).length).toBe(2);
    expect(newView.replace(startNew, startOld)).toBe(oldView);
    expect(newView).toContain("::int * 14 + 13");
  });
  it("touches no other object and drops nothing", () => {
    const code = NEW.replace(/--.*$/gm, "");
    expect(code.match(/create or replace (view|function) public\.\w+/g)).toEqual(["create or replace view public.staff_directory"]);
    expect(code).not.toMatch(/\bdrop\b|\bgrant\b|\brevoke\b|security_invoker/i);
  });
  it("Scheduling lets the overseer reach only the current period or the one before it", () => {
    const page = fs.readFileSync(path.resolve(__dirname, "../../pages/Scheduling.jsx"), "utf8");
    expect(page).toContain("const anchor = readOnly ? (anchorState ? shiftISO(todayISO, -14) : null) : anchorState;");
    expect(page).toContain("onPrev={readOnly ? undefined : goPrev}");
    expect(page).toContain("onNext={readOnly ? undefined : goNext}");
  });
});
