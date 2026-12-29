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

describe("Plaid feed: midday sync and 12-hour refresh", () => {
  const MID = read("supabase/migrations/20261229231700_plaid_bank_sync_midday.sql");
  const cmd = (src, sched) => src.split(`'${sched}', $cmd$`)[1].split("$cmd$")[0];
  it("the midday job runs the exact same command as the morning job", () => {
    expect(MID).toMatch(/cron\.schedule\('plaid-bank-sync-midday', '17 18 \* \* \*'/);
    expect(cmd(MID, "17 18 * * *")).toBe(cmd(MIG, "17 14 * * *"));
  });
  it("a login whose last bank update is over 12 hours old asks for a refresh", () => {
    expect(FN).toContain("const staleMs = 12 * 60 * 60 * 1000;");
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
    expect(FN).toMatch(/opts\.dryRun \|\| opts\.keepCursor \? null : item\.sync_cursor/);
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

describe("Plaid feed: add accounts to an importing login", () => {
  const ADD = read("supabase/migrations/20261224201500_plaid_add_accounts.sql");
  it("the SQL only inserts, never deletes or rewrites existing rows, and is service role only", () => {
    expect(ADD).not.toMatch(/delete\s+from/i);
    expect(ADD).toMatch(/environment = 'production' and sync_enabled/);
    expect(ADD).toMatch(/already on this login/);
    expect(ADD).toMatch(/already fed by another bank login/);
    expect(ADD).toMatch(/revoke all on function public\.plaid_add_accounts\(uuid, jsonb, boolean\) from public, anon, authenticated;/);
    expect(ADD).toMatch(/grant execute on function public\.plaid_add_accounts\(uuid, jsonb, boolean\) to service_role;/);
  });
  it("the link token turns the account picker on only for Add accounts, on the same login", () => {
    expect(FN).toMatch(/if \(body\.add_accounts === true\) req\.update = \{ account_selection_enabled: true \};/);
  });
  it("the real run never re-reads the accounts already importing from the start", () => {
    const block = FN.slice(FN.indexOf('action === "add_accounts"'), FN.indexOf('action === "preview"'));
    expect(block).toMatch(/keepCursor: true, mapping: onlyNew/);
    expect(block).toMatch(/const onlyNew = \{ accountToBank: m\.accountToBank/);
    expect(block).toMatch(/body\.dry_run !== false/);
    // checks first, then the history read, then the save, then the normal sync
    const iCheck = block.indexOf("p_dry_run: true"), iFresh = block.indexOf("keepCursor: true"), iSave = block.indexOf("p_dry_run: false"), iNormal = block.indexOf("const normal");
    expect(iCheck).toBeGreaterThan(0);
    expect(iCheck < iFresh && iFresh < iSave && iSave < iNormal).toBe(true);
    expect(block).toMatch(/was unticked at the bank/);
  });
  it("the page offers only accounts not already on the login and previews first", () => {
    expect(PAGE).toMatch(/filter\(\(a\) => !onLogin\[a\.account_id\]\)/);
    expect(PAGE).toMatch(/dry_run: true/);
    expect(PAGE).toMatch(/Add accounts/);
  });
  it("the save never refuses rows this same add read in (own_ids, 2026-12-23 failure)", () => {
    const block = FN.slice(FN.indexOf('action === "add_accounts"'), FN.indexOf('action === "preview"'));
    const iPeek = block.indexOf("pullAll(svc, item.environment, token, null)"), iCheck = block.indexOf("p_dry_run: true");
    expect(iPeek).toBeGreaterThan(0);
    expect(iPeek < iCheck).toBe(true);
    expect(block).toMatch(/own_ids: ownIds\[pa\] \?\? \[\]/);
    const MIG = fs.readFileSync(path.join(root, "supabase/migrations/20261225043000_plaid_add_accounts_own_rows.sql"), "utf8");
    expect(MIG).toMatch(/not coalesce\(jsonb_typeof\(v_row->'own_ids'\) = 'array' and \(v_row->'own_ids'\) \? t\.plaid_transaction_id, false\)/);
  });
});
