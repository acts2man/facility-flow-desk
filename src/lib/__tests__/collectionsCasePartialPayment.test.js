import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const sql = readFileSync(
  resolve(__dirname, "../../../supabase/migrations/20261215231500_collections_case_create_and_partial_payment.sql"),
  "utf8",
);

describe("collections: case create and partial payment (20261215231500)", () => {
  it("ensure_collection_case targets the live open-case index exactly", () => {
    expect(sql).toMatch(
      /on conflict \(resident_id, coalesce\(llc_id,''\), coalesce\(payer_alias_id,'00000000-0000-0000-0000-000000000000'::uuid\)\)\s+where status <> 'closed'/,
    );
    expect(sql).not.toMatch(/on conflict \(resident_id, coalesce\(llc_id,''\)\)\s+where/i);
  });

  it("log_collection_effort never writes a stale status over a closed case", () => {
    expect(sql).toContain("status              = case when status = 'closed' then status else v_new_status end");
  });

  it("a logged payment closes only when nothing overdue is left", () => {
    expect(sql).toContain("v_overdue := public.collections_case_overdue_balance(new.collection_case_id);");
    expect(sql).toMatch(/if v_overdue <= 0 then\s+update collection_case set status='closed'/);
  });

  it("revokes PUBLIC and anon on the touched functions", () => {
    for (const fn of ["ensure_collection_case(uuid, text)", "collections_case_overdue_balance(uuid, date)", "apply_collection_effort_followup()"]) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon;`);
    }
  });
});
