import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const mig = fs.readFileSync(path.join(root, "supabase/migrations/20261225223100_overseer_receipt_upload.sql"), "utf8");
const rb = fs.readFileSync(path.join(root, "supabase/rollbacks/20261225223100_rollback_overseer_receipt_upload.sql"), "utf8");
const page = fs.readFileSync(path.join(root, "src/pages/ReceiptSubmission.jsx"), "utf8");

describe("overseer card receipt upload", () => {
  it("the receipt page still uploads to billing-documents at receipts/<request id>/<file>", () => {
    expect(page).toContain("const path = `receipts/${receiptRecord.id}/${ts}-${i}.${ext}`;");
    expect(page).toContain("supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path");
  });

  it("adds only a billing-documents branch, limited to receipts of an open request", () => {
    expect(mig).toContain("when p_bucket = 'billing-documents' then");
    expect(mig).toContain("p_name ~ '^receipts/[^/]+/[^/]+$'");
    expect(mig).toContain("rp.status in ('pending', 'submitted', 'rejected')");
    expect(rb.split("$function$")[1]).not.toContain("billing-documents");
  });

  it("keeps every other branch of live's function and its hardening", () => {
    const body = (t) => t.split("$function$")[1];
    const withoutNew = body(mig).replace(/\n    when p_bucket = 'billing-documents' then[\s\S]*?\(20261225223100\)/, "");
    expect(withoutNew).toBe(body(rb));
    for (const t of [mig, rb]) {
      expect(t).toContain("set search_path to 'public', 'pg_temp'");
      expect(t).toContain("revoke all on function public.overseer_can_add_object(text,text) from public, anon;");
    }
  });
});
