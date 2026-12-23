// Pins the safety properties of the Plaid live feed (migration 20261224141700, edge function plaid-bank, page).
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));
import { summaryLines } from "@/lib/plaidBankApi";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIG = read("supabase/migrations/20261224141700_plaid_bank_sync.sql");
const FN = read("supabase/functions/plaid-bank/index.ts");
const PAGE = read("src/pages/BankConnections.jsx");
const API = read("src/lib/plaidBankApi.js");

describe("Plaid feed: database", () => {
  it("the bank-row writer, key reader and state writer are service role only", () => {
    for (const sig of ["plaid_get_credentials(text)", "plaid_ingest_transactions(jsonb, jsonb, jsonb, jsonb, boolean)", "plaid_save_mapping(uuid, jsonb)", "plaid_save_sync_state(uuid, text, text, text, jsonb)"]) {
      expect(MIG).toContain(`revoke all on function public.${sig}`);
      expect(MIG).toMatch(new RegExp(`revoke all on function public\\.${sig.replace(/[()]/g, "\\$&")}\\s+from public, anon, authenticated`));
    }
    expect(MIG).toMatch(/grant execute on function public\.plaid_ingest_transactions\(jsonb, jsonb, jsonb, jsonb, boolean\) to service_role;/);
  });
  it("saving keys needs an administrator; status never returns a value", () => {
    expect(MIG).toMatch(/plaid_set_credentials[\s\S]*?if not public\.is_exec\(\) then/);
    const status = MIG.slice(MIG.indexOf("function public.plaid_credentials_status"), MIG.indexOf("function public.plaid_get_credentials"));
    expect(status).not.toMatch(/decrypted_secret/);
  });
  it("matching claims only unclaimed manual rows on the same account, date, amount and direction, one each", () => {
    expect(MIG).toMatch(/bt\.plaid_transaction_id is null/);
    expect(MIG).toMatch(/bt\.source = 'csv'/);
    expect(MIG).toMatch(/not \(bt\.id = any \(v_claimed_ids\)\)/);
    expect(MIG).toMatch(/set plaid_transaction_id = v_pid, source = 'plaid'\s+where id = v_claim/);
  });
  it("pending rows never write and removed rows are never deleted", () => {
    expect(MIG).toMatch(/'pending'\)::boolean, false\) then n_pending/);
    expect(MIG).not.toMatch(/delete\s+from\s+(public\.)?bank_transaction/i);
  });
  it("cron sends the token from Vault and uses cron.schedule", () => {
    expect(MIG).toMatch(/cron\.schedule\('plaid-bank-sync-daily'/);
    expect(MIG).toMatch(/name='timesheet_cron_token'/);
  });
});

describe("Plaid feed: edge function", () => {
  it("is declared with verify_jwt on", () => {
    expect(read("supabase/config.toml")).toMatch(/\[functions\.plaid-bank\]\nverify_jwt = true/);
  });
  it("checks the caller in SQL and accepts the cron token only for sync_all", () => {
    expect(FN).toMatch(/asCaller\.rpc\("plaid_credentials_status"\)/);
    expect(FN).toMatch(/action === "sync_all" && !!cronToken && typeof body\.cron_token === "string" && safeEqual/);
  });
  it("writes bank rows only through plaid_ingest_transactions", () => {
    expect(FN).not.toMatch(/from\("bank_transaction"\)\.(insert|update|upsert|delete)/);
  });
  it("sandbox never saves accounts or imports, and the daily run reads production logins that were started", () => {
    expect(FN).toMatch(/action === "save_mapping"\) \{\s+if \(item\.environment !== "production"\)/);
    expect(FN).toMatch(/action === "start_import"\) \{\s+if \(item\.environment !== "production"\)/);
    expect(FN).toMatch(/\.eq\("environment", "production"\)\.eq\("sync_enabled", true\)/);
  });
  it("moves the cursor only after the rows are in, and never on a preview", () => {
    expect(FN).toMatch(/opts\.dryRun \? null : item\.sync_cursor/);
    const ingestAt = FN.indexOf('svc.rpc("plaid_ingest_transactions"');
    const saveAt = FN.indexOf('p_cursor: pulled.nextCursor');
    expect(ingestAt).toBeGreaterThan(0);
    expect(saveAt).toBeGreaterThan(ingestAt);
  });
});

describe("Plaid feed: page", () => {
  it("never writes a table directly and never handles a bank password", () => {
    expect(API).not.toMatch(/\.from\(/);
    expect(PAGE).not.toMatch(/base44/);
  });
  it("summary lines say would-be on a preview", () => {
    const lines = summaryLines({ inserted: 3, matched_existing: 2, before_start_date: 4 }, true);
    expect(lines[0]).toMatch(/3 new transaction\(s\) would be added/);
    expect(lines[1]).toMatch(/2 would be matched/);
    expect(lines.join(" ")).toMatch(/4 are dated before the start date/);
    expect(summaryLines({ inserted: 1 }, false)[0]).toMatch(/were added/);
  });
});
