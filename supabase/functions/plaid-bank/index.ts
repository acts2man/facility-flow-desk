// plaid-bank (Supabase Edge Function): the live bank feed. The ONLY code that talks to Plaid.
//
// WHO MAY CALL (verify_jwt is ON in supabase/config.toml):
//   * a signed-in login for whom plaid_credentials_status() says can_manage (an active platform admin, is_exec()),
//     asked AS THE CALLER with their own token, so the rule lives in SQL;
//   * the daily pg_cron job, action sync_all only, with body.cron_token equal to the CRON_TOKEN function secret
//     (constant-time compare; an unset secret accepts nothing).
// Nobody else gets anything. The browser never sees a Plaid key or a bank access token.
//
// WHAT IT WRITES: plaid_item / plaid_item_account (service role), the access token in Vault (plaid_store_access_token),
// bank_account.plaid_connected, and bank rows ONLY through plaid_ingest_transactions() (duplicate matching lives there).
// After a real ingest it opens card receipt requests (receipt_pending) and emails card holders (_shared/cardReceipts.ts,
// off until app_config 'plaid_card_receipts_from' is set).
// Sandbox logins never write a bank row: their preview is a dry run and they cannot be switched to importing.
// Nothing here logs a transaction, an account number or a token.

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { bearerToken, safeEqual } from "../_shared/crmSendAuth.ts";
import {
  PLAID_HOSTS, type PlaidEnv, type PlaidTxn, addSummaries, isIsoDate, nextDay, plaidEnv, plainPlaidError,
  statusForPlaidError, suggestMapping, toIngestRows, validateMapping,
} from "../_shared/plaidBank.ts";
import { openPlaidCardReceipts } from "../_shared/cardReceipts.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type PlaidResult = { ok: true; data: Record<string, unknown> } | { ok: false; code: string | null };

async function plaidCall(svc: SupabaseClient, env: PlaidEnv, path: string, body: Record<string, unknown>): Promise<PlaidResult> {
  const cred = await svc.rpc("plaid_get_credentials", { p_environment: env });
  const c = (cred.data ?? {}) as { client_id?: string; secret?: string };
  if (cred.error || !c.client_id || !c.secret) return { ok: false, code: "KEYS_NOT_SAVED" };
  let res: Response;
  try {
    res = await fetch(PLAID_HOSTS[env] + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: c.client_id, secret: c.secret, ...body }),
    });
  } catch {
    return { ok: false, code: null };
  }
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) return { ok: false, code: typeof data.error_code === "string" ? data.error_code : null };
  return { ok: true, data };
}

function refuse(code: string | null | undefined, extra: Record<string, unknown> = {}) {
  const message = code === "KEYS_NOT_SAVED" ? "Save the Plaid keys for this environment first." : plainPlaidError(code);
  return json({ ok: false, error_code: code, message, ...extra }, 200);
}

interface ItemRow { id: string; plaid_item_id: string; environment: PlaidEnv; institution_name: string; sync_cursor: string | null; sync_enabled: boolean; status: string }

async function loadItem(svc: SupabaseClient, id: unknown): Promise<ItemRow | null> {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await svc.from("plaid_item")
    .select("id, plaid_item_id, environment, institution_name, sync_cursor, sync_enabled, status").eq("id", id).maybeSingle();
  return (data as ItemRow) ?? null;
}

async function accessToken(svc: SupabaseClient, itemId: string): Promise<string | null> {
  const r = await svc.rpc("plaid_get_access_token", { p_item: itemId });
  return typeof r.data === "string" && r.data ? r.data : null;
}

/** Every page of /transactions/sync from a cursor. Restarts (max 3) if the bank changes data mid-way. */
async function pullAll(svc: SupabaseClient, env: PlaidEnv, token: string, cursor: string | null) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let cur = cursor;
    const added: PlaidTxn[] = [];
    const modified: PlaidTxn[] = [];
    const removed: string[] = [];
    let status: string | null = null;
    let restart = false;
    for (let page = 0; page < 200; page++) {
      const r = await plaidCall(svc, env, "/transactions/sync", {
        access_token: token, cursor: cur ?? undefined, count: 500, options: { include_original_description: true },
      });
      if (!r.ok) {
        if (r.code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION") { restart = true; break; }
        return { ok: false as const, code: r.code };
      }
      const d = r.data as { added?: PlaidTxn[]; modified?: PlaidTxn[]; removed?: { transaction_id: string }[]; next_cursor?: string; has_more?: boolean; transactions_update_status?: string };
      added.push(...(d.added ?? []));
      modified.push(...(d.modified ?? []));
      for (const x of d.removed ?? []) removed.push(x.transaction_id);
      status = d.transactions_update_status ?? status;
      cur = d.next_cursor ?? cur;
      if (!d.has_more) return { ok: true as const, added, modified, removed, nextCursor: cur, updateStatus: status };
    }
    if (!restart) return { ok: false as const, code: "TOO_MANY_PAGES" };
  }
  return { ok: false as const, code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" };
}

async function storedMapping(svc: SupabaseClient, itemId: string) {
  const { data } = await svc.from("plaid_item_account").select("plaid_account_id, bank_account_id, sync_from").eq("plaid_item_uuid", itemId);
  const accountToBank: Record<string, string> = {};
  const syncFrom: Record<string, string> = {};
  for (const r of (data ?? []) as { plaid_account_id: string; bank_account_id: string; sync_from: string }[]) {
    accountToBank[r.plaid_account_id] = r.bank_account_id;
    syncFrom[r.bank_account_id] = r.sync_from;
  }
  return { accountToBank, syncFrom };
}

/** When Plaid last updated this login from the bank, any login error, and a refresh request when it is stale. */
// /transactions/refresh is a separately billed Plaid add-on (may not be enabled): ask at most once per stale period.
// If the previous run already asked (or was refused) and the bank's last update has not moved, do not ask again.
async function bankHealth(svc: SupabaseClient, itemId: string, env: PlaidEnv, token: string) {
  const g = await plaidCall(svc, env, "/item/get", { access_token: token });
  if (!g.ok) return { read_error: g.code ?? "NO_ANSWER" };
  const d = g.data as { item?: { error?: { error_code?: string } | null }; status?: { transactions?: { last_successful_update?: string | null; last_failed_update?: string | null } | null } };
  const tx = d.status?.transactions ?? null;
  const lastOk = tx?.last_successful_update ?? null;
  const out: Record<string, unknown> = {
    item_error: d.item?.error?.error_code ?? null,
    last_successful_update: lastOk,
    last_failed_update: tx?.last_failed_update ?? null,
  };
  // 12 hours, not 24: a refresh we ask for at 14:17 makes Plaid's last update ~14:17, so the next day's run sees it a few
  // seconds UNDER 24 hours and never asked again (Wells Fargo stalled Dec 28-29 that way). The midday run reads what the
  // morning refresh fetched and, with an update under 12 hours old, does not ask again.
  const staleMs = 12 * 60 * 60 * 1000;
  const { data: prevRow } = await svc.from("plaid_item").select("last_sync_summary").eq("id", itemId).maybeSingle();
  const prev = ((prevRow as { last_sync_summary?: { bank_status?: Record<string, unknown> } } | null)?.last_sync_summary?.bank_status) ?? null;
  const askedForThisPeriod = !!prev?.refresh_requested && (prev.last_successful_update ?? null) === lastOk;
  if (askedForThisPeriod) out.refresh_requested = prev!.refresh_requested;
  if (!askedForThisPeriod && !d.item?.error && (!lastOk || Date.now() - new Date(lastOk).getTime() > staleMs)) {
    const r = await plaidCall(svc, env, "/transactions/refresh", { access_token: token });
    out.refresh_requested = r.ok ? "ok" : (r.code ?? "NO_ANSWER");
  }
  return out;
}

/** Pull and ingest for one login. dryRun: nothing written and the cursor is not moved. */
async function syncItem(svc: SupabaseClient, item: ItemRow, opts: { dryRun: boolean; keepCursor?: boolean; mapping?: { accountToBank: Record<string, string>; syncFrom: Record<string, string> } }) {
  const token = await accessToken(svc, item.id);
  if (!token) return { ok: false, code: "NO_TOKEN" as string | null };
  const map = opts.mapping ?? await storedMapping(svc, item.id);
  if (Object.keys(map.accountToBank).length === 0) return { ok: false, code: "NO_MAPPING" as string | null };
  // keepCursor: a one-off read from the start (used for accounts just added); the saved position is not touched.
  const pulled = await pullAll(svc, item.environment, token, opts.dryRun || opts.keepCursor ? null : item.sync_cursor);
  if (!pulled.ok) {
    if (!opts.dryRun && !opts.keepCursor) {
      await svc.rpc("plaid_save_sync_state", {
        p_item: item.id, p_cursor: null, p_status: statusForPlaidError(pulled.code), p_error_code: pulled.code ?? "NO_ANSWER", p_summary: null,
      });
    }
    return { ok: false, code: pulled.code };
  }
  // A modified row that is posted and not yet in the CRM (a pending row that posted under the same id) is added the
  // normal way; one already in the CRM only gets a note (p_modified).
  const { rows } = toIngestRows([...pulled.added, ...pulled.modified], map.accountToBank);
  const { unmapped } = toIngestRows(pulled.added, map.accountToBank);
  const changed = toIngestRows(pulled.modified, map.accountToBank).rows;
  const ing = await svc.rpc("plaid_ingest_transactions", {
    p_rows: rows, p_removed: pulled.removed, p_modified: changed, p_sync_from: map.syncFrom, p_dry_run: opts.dryRun,
  });
  if (ing.error) return { ok: false, code: "INGEST_FAILED" as string | null };
  // Card charges get a receipt request + email to the card holder, the same way a CSV import does. Off until
  // app_config 'plaid_card_receipts_from' holds a date; never on a dry run; never throws (cardReceipts.ts).
  const receipts = opts.dryRun ? null : await openPlaidCardReceipts(
    svc, [...rows, ...changed].map((r) => String((r as { plaid_transaction_id?: string }).plaid_transaction_id ?? "")),
  ).catch(() => null);
  // Real runs only: when Plaid last heard from the bank (read-only /item/get), and, if that is over 12 hours old,
  // a best-effort /transactions/refresh so new days are fetched for the next run (the midday run). Never fails the sync.
  const bankStatus = opts.dryRun || opts.keepCursor ? null : await bankHealth(svc, item.id, item.environment, token).catch(() => null);
  const summary = {
    ...(ing.data as Record<string, unknown>), other_accounts_skipped: unmapped, update_status: pulled.updateStatus,
    ...(receipts ? { card_receipts: receipts } : {}),
    ...(bankStatus ? { bank_status: bankStatus } : {}),
  };
  if (!opts.dryRun && !opts.keepCursor) {
    // Cursor moves only after the rows are in. A failure above leaves it where it was, and re-reading is safe.
    const saved = await svc.rpc("plaid_save_sync_state", {
      p_item: item.id, p_cursor: pulled.nextCursor, p_status: "active", p_error_code: null,
      p_summary: { ...summary, sample_new: undefined, sample_matched: undefined, at: new Date().toISOString() },
    });
    // The rows are in. If the cursor did not save, the next run re-reads the same rows and skips them (same Plaid ids).
    if (saved.error) return { ok: true, summary: { ...summary, warning: "Imported, but the sync position did not save. The next run re-checks the same days." } };
  }
  return { ok: true, summary };
}

async function activeCrmAccounts(svc: SupabaseClient) {
  const { data } = await svc.from("bank_account").select("id, llc_id, bank_name, last_four, account_name, active").eq("active", true).order("llc_id");
  const list = (data ?? []) as { id: string; llc_id: string; bank_name: string | null; last_four: string | null; account_name: string | null; active: boolean }[];
  const out = [];
  for (const a of list) {
    // Last row from ANY source: after a disconnect the feed's own rows count too (a new login gets new Plaid ids).
    const { data: last } = await svc.from("bank_transaction").select("transaction_date").eq("bank_account_id", a.id)
      .order("transaction_date", { ascending: false }).limit(1).maybeSingle();
    const lastCsv = (last as { transaction_date?: string } | null)?.transaction_date ?? null;
    out.push({ ...a, last_manual_date: lastCsv, suggested_sync_from: lastCsv ? nextDay(lastCsv) : null });
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, reason: "method_not_allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const cronToken = Deno.env.get("CRON_TOKEN") ?? "";
  const svc = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = String(body.action ?? "");

  // ── who is asking ──
  const isCron = action === "sync_all" && !!cronToken && typeof body.cron_token === "string" && safeEqual(body.cron_token, cronToken);
  if (!isCron) {
    const authHeader = req.headers.get("Authorization") || "";
    const bearer = bearerToken(authHeader);
    if (!bearer || bearer === anonKey || bearer === serviceKey) return json({ ok: false, reason: "not_signed_in" }, 401);
    const asCaller = createClient(url, anonKey, {
      global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false },
    });
    const st = await asCaller.rpc("plaid_credentials_status");
    if (st.error || !(st.data as { can_manage?: boolean } | null)?.can_manage) return json({ ok: false, reason: "not_allowed" }, 403);
  }

  // ── daily run, or "Sync all now" ──
  if (action === "sync_all") {
    const { data } = await svc.from("plaid_item")
      .select("id, plaid_item_id, environment, institution_name, sync_cursor, sync_enabled, status")
      .eq("environment", "production").eq("sync_enabled", true);
    const results = [];
    let total: Record<string, number> = {};
    for (const item of (data ?? []) as ItemRow[]) {
      const r = await syncItem(svc, item, { dryRun: false });
      if (r.ok) total = addSummaries(total, r.summary as Record<string, unknown>);
      results.push({ id: item.id, institution_name: item.institution_name, ok: r.ok, error: r.ok ? null : plainPlaidError(r.code) });
    }
    return json({ ok: true, logins: results.length, total, results });
  }

  if (action === "link_token") {
    const existing = body.item_id ? await loadItem(svc, body.item_id) : null;
    const env = existing ? existing.environment : plaidEnv(body.environment);
    if (!env) return json({ ok: false, message: "Choose sandbox or production." });
    const req: Record<string, unknown> = {
      client_name: "Sacramento Senior Care", language: "en", country_codes: ["US"],
      user: { client_user_id: "crm-bank-connections" },
    };
    const redirect = Deno.env.get("PLAID_REDIRECT_URI");
    if (redirect) req.redirect_uri = redirect;
    if (existing) {
      const token = await accessToken(svc, existing.id);
      if (!token) return refuse("NO_TOKEN");
      req.access_token = token; // update mode: the holder signs in again, same login
      // "Add accounts": the same login, with the bank's account picker shown again so more accounts can be shared.
      if (body.add_accounts === true) req.update = { account_selection_enabled: true };
    } else {
      req.products = ["transactions"];
      req.transactions = { days_requested: 90 };
    }
    const r = await plaidCall(svc, env, "/link/token/create", req);
    if (!r.ok) return refuse(r.code);
    return json({ ok: true, link_token: r.data.link_token, environment: env });
  }

  if (action === "exchange") {
    const env = plaidEnv(body.environment);
    const publicToken = typeof body.public_token === "string" ? body.public_token : "";
    if (!env || !publicToken) return json({ ok: false, message: "Missing the bank sign-in result." });
    const ex = await plaidCall(svc, env, "/item/public_token/exchange", { public_token: publicToken });
    if (!ex.ok) return refuse(ex.code);
    const token = String(ex.data.access_token ?? "");
    const plaidItemId = String(ex.data.item_id ?? "");
    const acc = await plaidCall(svc, env, "/accounts/get", { access_token: token });
    if (!acc.ok) {
      await plaidCall(svc, env, "/item/remove", { access_token: token });
      return refuse(acc.code);
    }
    const inst = (body.institution ?? {}) as { institution_id?: string; name?: string };
    const { data: ins, error: insErr } = await svc.from("plaid_item").insert({
      plaid_item_id: plaidItemId, institution_id: inst.institution_id ?? null,
      institution_name: String(inst.name || "Bank").slice(0, 120), environment: env, status: "active", sync_enabled: false,
    }).select("id").single();
    if (insErr || !ins) {
      await plaidCall(svc, env, "/item/remove", { access_token: token });
      return json({ ok: false, message: "This bank login is already connected, or it could not be saved." });
    }
    const stored = await svc.rpc("plaid_store_access_token", { p_item: (ins as { id: string }).id, p_token: token });
    if (stored.error) {
      await svc.from("plaid_item").delete().eq("id", (ins as { id: string }).id);
      await plaidCall(svc, env, "/item/remove", { access_token: token });
      return json({ ok: false, message: "The bank login could not be stored safely. Nothing was kept." });
    }
    const accounts = ((acc.data.accounts ?? []) as { account_id: string; mask?: string; name?: string; official_name?: string; type?: string; subtype?: string }[])
      .map((a) => ({ account_id: a.account_id, mask: a.mask ?? null, name: a.name ?? null, official_name: a.official_name ?? null, type: a.type ?? null, subtype: a.subtype ?? null }));
    const crm = await activeCrmAccounts(svc);
    return json({ ok: true, item_id: (ins as { id: string }).id, environment: env, accounts, suggested: suggestMapping(accounts, crm), crm_accounts: crm });
  }

  // Everything below works on one saved login.
  const item = await loadItem(svc, body.item_id);
  if (!item) return json({ ok: false, message: "That bank login is not in the CRM." });

  if (action === "accounts") {
    const token = await accessToken(svc, item.id);
    if (!token) return refuse("NO_TOKEN");
    const acc = await plaidCall(svc, item.environment, "/accounts/get", { access_token: token });
    if (!acc.ok) return refuse(acc.code);
    const accounts = ((acc.data.accounts ?? []) as { account_id: string; mask?: string; name?: string; type?: string; subtype?: string }[])
      .map((a) => ({ account_id: a.account_id, mask: a.mask ?? null, name: a.name ?? null, type: a.type ?? null, subtype: a.subtype ?? null }));
    const crm = await activeCrmAccounts(svc);
    return json({ ok: true, accounts, suggested: suggestMapping(accounts, crm), crm_accounts: crm, current: await storedMapping(svc, item.id) });
  }

  // Check a mapping sent from the page against Plaid's real accounts and the CRM's active ones.
  async function checkedMapping() {
    const token = await accessToken(svc, item!.id);
    if (!token) return { ok: false as const, message: plainPlaidError("NO_TOKEN") };
    const acc = await plaidCall(svc, item!.environment, "/accounts/get", { access_token: token });
    if (!acc.ok) return { ok: false as const, message: plainPlaidError(acc.code) };
    const plaidAccounts = (acc.data.accounts ?? []) as { account_id: string; mask?: string; name?: string }[];
    const crm = await activeCrmAccounts(svc);
    const v = validateMapping(body.mapping, plaidAccounts.map((a) => a.account_id), crm.map((c) => c.id));
    if (!v.ok) return { ok: false as const, message: v.error };
    const syncFrom: Record<string, string> = {};
    const sent = (body.sync_from ?? {}) as Record<string, unknown>;
    for (const bank of Object.values(v.map)) {
      const d = sent[bank];
      if (!isIsoDate(d)) return { ok: false as const, message: "Every chosen account needs a start date." };
      syncFrom[bank] = d;
    }
    return { ok: true as const, accountToBank: v.map, syncFrom, plaidAccounts };
  }

  if (action === "save_mapping") {
    if (item.environment !== "production") return json({ ok: false, message: "A sandbox test is never saved to real accounts." });
    if (item.sync_enabled) return json({ ok: false, message: "This login is already importing, so its accounts are fixed. Ask Claude to change them." });
    const m = await checkedMapping();
    if (!m.ok) return json({ ok: false, message: m.message });
    const rows = Object.entries(m.accountToBank).map(([pa, bank]) => {
      const a = m.plaidAccounts.find((x) => x.account_id === pa);
      return { plaid_account_id: pa, bank_account_id: bank, mask: a?.mask ?? null, plaid_name: a?.name ?? null, sync_from: m.syncFrom[bank] };
    });
    // One SQL transaction: replaces the mapping, refuses a start date the feed already covered.
    const saved = await svc.rpc("plaid_save_mapping", { p_item: item.id, p_rows: rows });
    const out = (saved.data ?? {}) as { ok?: boolean; error?: string; saved?: number };
    if (saved.error || !out.ok) return json({ ok: false, message: out.error || "The account choices could not be saved." });
    return json({ ok: true, saved: out.saved });
  }

  // Add more accounts to a login that is already importing (after "Add accounts" in Plaid update mode). Only NEW
  // accounts are sent; the ones already importing keep their rows and dates. Order, so a failure never strands a new
  // account without its history:
  //   0. the new accounts' Plaid transaction ids are read (own_ids, see migration 20261225043000);
  //   1. every SQL check runs first (plaid_add_accounts dry run) and every account already on the login must still be
  //      shared (an account unticked at the bank is refused, never silently dropped);
  //   2. the NEW accounts alone are read once from the start (saved position untouched; rows are keyed by Plaid id,
  //      so a retry never doubles them). The accounts already importing are never re-read from the start;
  //   3. the new accounts are saved, then the normal sync runs from the saved position.
  // dry_run (default): steps 1 and 2 without writing anything.
  if (action === "add_accounts") {
    if (item.environment !== "production" || !item.sync_enabled) return json({ ok: false, message: "Use Choose accounts for a login that is not importing yet." });
    const m = await checkedMapping();
    if (!m.ok) return json({ ok: false, message: m.message });
    const current = await storedMapping(svc, item.id);
    const shared = new Set(m.plaidAccounts.map((a) => a.account_id));
    if (Object.keys(current.accountToBank).some((pa) => !shared.has(pa))) {
      return json({ ok: false, message: "An account that is already importing was unticked at the bank. Nothing was changed. Press Add accounts again and keep every account that is importing ticked." });
    }
    const newPairs = Object.entries(m.accountToBank);
    if (newPairs.length === 0) return json({ ok: false, message: "Pick at least one new account to import." });
    const currentBanks = new Set(Object.values(current.accountToBank));
    for (const [pa, bank] of newPairs) {
      if (current.accountToBank[pa] || currentBanks.has(bank)) return json({ ok: false, message: "One of those accounts is already on this login." });
    }
    // The Plaid ids of every transaction on the new accounts, read before anything is checked or written. The save
    // check leaves rows with these ids out of "the feed already wrote this account" (they come from this add, or from
    // an earlier try of it whose save failed), so the history read below can never block its own save.
    const token = await accessToken(svc, item.id);
    if (!token) return refuse("NO_TOKEN");
    const peek = await pullAll(svc, item.environment, token, null);
    if (!peek.ok) return refuse(peek.code);
    const ownIds: Record<string, string[]> = {};
    for (const t of [...peek.added, ...peek.modified]) {
      if (m.accountToBank[t.account_id]) (ownIds[t.account_id] ??= []).push(t.transaction_id);
    }
    const rows = newPairs.map(([pa, bank]) => {
      const a = m.plaidAccounts.find((x) => x.account_id === pa);
      return { plaid_account_id: pa, bank_account_id: bank, mask: a?.mask ?? null, plaid_name: a?.name ?? null, sync_from: m.syncFrom[bank], own_ids: ownIds[pa] ?? [] };
    });
    const check = await svc.rpc("plaid_add_accounts", { p_item: item.id, p_rows: rows, p_dry_run: true });
    const chk = (check.data ?? {}) as { ok?: boolean; error?: string };
    if (check.error || !chk.ok) return json({ ok: false, message: chk.error || "The new accounts could not be checked." });
    const dryRun = body.dry_run !== false;
    const onlyNew = { accountToBank: m.accountToBank, syncFrom: m.syncFrom };
    const fresh = await syncItem(svc, item, { dryRun, keepCursor: true, mapping: onlyNew });
    if (!fresh.ok) return refuse(fresh.code);
    if (dryRun) return json({ ok: true, dry_run: true, summary: fresh.summary });
    const saved = await svc.rpc("plaid_add_accounts", { p_item: item.id, p_rows: rows, p_dry_run: false });
    const out = (saved.data ?? {}) as { ok?: boolean; error?: string; added?: number };
    if (saved.error || !out.ok) return json({ ok: false, message: (out.error || "The new accounts could not be saved.") + " Their transactions read so far stay in the CRM; ask Claude to finish the link." });
    const normal = await syncItem(svc, item, { dryRun: false });
    const freshSum = fresh.summary as Record<string, unknown>;
    if (!normal.ok) {
      return json({ ok: true, added: out.added, summary: { ...freshSum, warning: `The accounts were added and their history read, but the regular sync failed (${plainPlaidError(normal.code)}). The daily run will try again.` } });
    }
    const normalSum = normal.summary as Record<string, unknown>;
    return json({ ok: true, added: out.added, summary: { ...addSummaries(normalSum, freshSum), warning: normalSum.warning } });
  }

  if (action === "preview") {
    let mapping;
    if (item.environment === "sandbox") {
      const m = await checkedMapping();
      if (!m.ok) return json({ ok: false, message: m.message });
      mapping = { accountToBank: m.accountToBank, syncFrom: m.syncFrom };
    }
    const r = await syncItem(svc, item, { dryRun: true, mapping });
    if (!r.ok) return r.code === "NO_MAPPING" ? json({ ok: false, message: "Choose and save the accounts first." }) : refuse(r.code);
    return json({ ok: true, dry_run: true, summary: r.summary });
  }

  if (action === "start_import") {
    if (item.environment !== "production") return json({ ok: false, message: "A sandbox test never imports." });
    const map = await storedMapping(svc, item.id);
    const banks = Object.values(map.accountToBank);
    if (banks.length === 0) return json({ ok: false, message: "Choose and save the accounts first." });
    await svc.from("plaid_item").update({ sync_enabled: true }).eq("id", item.id);
    await svc.from("bank_account").update({ plaid_connected: true }).in("id", banks);
    const r = await syncItem(svc, { ...item, sync_enabled: true }, { dryRun: false });
    if (!r.ok) return refuse(r.code, { started: true });
    return json({ ok: true, started: true, summary: r.summary });
  }

  if (action === "sync") {
    if (item.environment !== "production" || !item.sync_enabled) return json({ ok: false, message: "This login is not importing yet." });
    const r = await syncItem(svc, item, { dryRun: false });
    if (!r.ok) return refuse(r.code);
    return json({ ok: true, summary: r.summary });
  }

  if (action === "remove") {
    const token = await accessToken(svc, item.id);
    const map = await storedMapping(svc, item.id);
    if (token) await plaidCall(svc, item.environment, "/item/remove", { access_token: token });
    const banks = Object.values(map.accountToBank);
    if (banks.length) await svc.from("bank_account").update({ plaid_connected: false }).in("id", banks);
    // Deleting the login removes its account links and its Vault token (trigger). Bank rows already imported stay.
    await svc.from("plaid_item").delete().eq("id", item.id);
    return json({ ok: true, removed: true });
  }

  return json({ ok: false, reason: "unknown_action" }, 400);
});
