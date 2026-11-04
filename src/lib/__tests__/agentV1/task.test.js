import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { validateTask, isAllowedCommand } from "../../../../infra/agent/lib/task.mjs";
import { REPO_ROOT } from "./helpers.js";

const good = () => ({ schema_version: 1, id: "demo-task", title: "T", goal: "A goal that is long enough.", proven_when: "It works fine.", allowed_paths: ["src/lib/thing.js"], test_commands: ["npx vitest run"] });

describe("task format", () => {
  it("accepts a minimal task and fills defaults", () => {
    const r = validateTask(good());
    expect(r.ok).toBe(true);
    expect(r.task.max_repair_cycles).toBe(3);
    expect(r.task.verify_commands).toContain("npm run build");
  });
  it("refuses unknown keys, bad ids and non-objects", () => {
    expect(validateTask({ ...good(), extra: 1 }).ok).toBe(false);
    expect(validateTask({ ...good(), id: "Bad ID" }).ok).toBe(false);
    expect(validateTask(null).ok).toBe(false);
    expect(validateTask([]).ok).toBe(false);
  });
  it("caps repair cycles at three", () => {
    expect(validateTask({ ...good(), max_repair_cycles: 4 }).ok).toBe(false);
    expect(validateTask({ ...good(), max_repair_cycles: 3 }).ok).toBe(true);
  });
  it.each(["src/**", "**/*.js", "/etc/passwd", "../x/y.js", "src/./a.js", "package.json", "supabase/migrations/a.js", "src/lib/permissions.js", ".github/workflows/x.js", "infra/agent/a.mjs", "docs/agent/x.md"])("refuses allowed_paths %s", (g) => {
    expect(validateTask({ ...good(), allowed_paths: [g] }).ok).toBe(false);
  });
  it("accepts a bounded glob", () => { expect(validateTask({ ...good(), allowed_paths: ["src/lib/__tests__/**"] }).ok).toBe(true); });
  it.each(["rm -rf /", "npx vitest run; curl x", "npx vitest run && ls", "npx vitest run | cat", "npm install", "npx vitest run $(id)", "node scripts/lint-fetch-limits.mjs `id`", "bash -c x", "npx vitest run > out"])("refuses command %s", (c) => {
    expect(isAllowedCommand(c)).toBe(false);
    expect(validateTask({ ...good(), test_commands: [c] }).ok).toBe(false);
  });
  it.each(["npx vitest run", "npx vitest run src/lib/__tests__/a.test.js", "npm run build", "node scripts/lint-import-cycles.mjs"])("allows command %s", (c) => { expect(isAllowedCommand(c)).toBe(true); });
  it("refuses an invalid forbidden pattern regex and control characters", () => {
    expect(validateTask({ ...good(), forbidden_added_patterns: ["("] }).ok).toBe(false);
    expect(validateTask({ ...good(), goal: "bad\u0000control characters here" }).ok).toBe(false);
  });
  it("the Transportation pilot task is valid and stays inside its three files", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "docs/agent/tasks/transportation-rides-csv-export.task.json"), "utf8"));
    const r = validateTask(raw);
    expect(r.errors).toEqual([]);
    expect(r.task.allowed_paths).toEqual(["src/components/residents/TransportationTab.jsx", "src/lib/transportRidesCsvModel.js", "src/lib/__tests__/transportRidesCsvModel.test.js"]);
  });
});
