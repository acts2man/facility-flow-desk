// The domain index must never point at a document that has moved or disappeared.
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";

const ROOT = join(__dirname, "../../../..");
const INDEX = join(ROOT, "docs/agent/DOMAIN_INDEX.md");
const text = readFileSync(INDEX, "utf8");

describe("docs/agent/DOMAIN_INDEX.md", () => {
  it("every relative markdown link resolves to a file", () => {
    const links = [...text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)].map((m) => m[1]).filter((l) => !/^https?:/.test(l));
    expect(links.length).toBeGreaterThan(20);
    const missing = links.filter((l) => !existsSync(resolve(dirname(INDEX), l)));
    expect(missing).toEqual([]);
  });
  it("every repo path written in backticks resolves", () => {
    const paths = [...text.matchAll(/`((?:supabase|src|scripts|docs|\.github|\.claude)\/[A-Za-z0-9_./\-]+\.[a-z]+)`/g)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(10);
    const missing = paths.filter((p) => !existsSync(join(ROOT, p)));
    expect(missing).toEqual([]);
  });
  it("points at the operating rules, the guardrail, the payment contract and the migration rules", () => {
    for (const must of ["CLAUDE_OPERATING_RULES.md", "BILLING_GUARDRAIL.md", "PAYMENT_1099_ARCHITECTURE.md", "TASK_ROUTING_AND_VERIFICATION.md", "MIGRATION_CUTOVER_PLAN.md", "section 0A", "protected-paths.json"]) {
      expect(text).toContain(must);
    }
  });
});
