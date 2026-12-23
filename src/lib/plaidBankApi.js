// Bank Connections page: every call it makes. Reads go through two SECURITY DEFINER functions that return no key and no
// token (plaid_credentials_status, plaid_connection_overview). Keys are saved with plaid_set_credentials (administrator only).
// Everything that talks to Plaid or writes bank rows is the edge function plaid-bank (supabase/functions/plaid-bank).
import { supabase } from "@/lib/supabaseClient";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

export async function getPlaidStatus() {
  return unwrap(await supabase.rpc("plaid_credentials_status"));
}

export async function getPlaidOverview() {
  return unwrap(await supabase.rpc("plaid_connection_overview")) || [];
}

/** Saves the keys into Vault. A blank box keeps what is already saved. Returns the new yes/no status. */
export async function savePlaidKeys(environment, clientId, secret) {
  return unwrap(await supabase.rpc("plaid_set_credentials", {
    p_environment: environment, p_client_id: clientId || null, p_secret: secret || null,
  }));
}

/** One call to the plaid-bank function. Always resolves { ok, ... }; a refusal carries a plain message. */
export async function plaidBank(action, payload = {}) {
  const { data, error } = await supabase.functions.invoke("plaid-bank", { body: { action, ...payload } });
  if (error) {
    try {
      const j = await error.context?.json?.();
      if (j) return { ok: false, message: j.message || (j.reason === "not_allowed" ? "Only an administrator can do this." : "The request was refused."), ...j };
    } catch { /* fall through */ }
    return { ok: false, message: "Could not reach the bank feed service. Try again in a minute." };
  }
  return data || { ok: false, message: "No answer." };
}

let scriptPromise = null;
/** Loads Plaid's own Link script once (it is the only place the bank sign-in happens). */
export function loadPlaidLink() {
  if (typeof window !== "undefined" && window.Plaid) return Promise.resolve(window.Plaid);
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
      s.async = true;
      s.onload = () => (window.Plaid ? resolve(window.Plaid) : reject(new Error("Plaid did not load")));
      s.onerror = () => { scriptPromise = null; reject(new Error("Plaid did not load")); };
      document.head.appendChild(s);
    });
  }
  return scriptPromise;
}

/** Opens Plaid Link. Resolves { public_token, institution } on success, or null if the person closed it. */
export async function openPlaidLink(linkToken) {
  const Plaid = await loadPlaidLink();
  return new Promise((resolve) => {
    const handler = Plaid.create({
      token: linkToken,
      onSuccess: (public_token, metadata) => {
        resolve({ public_token, institution: metadata?.institution ? { institution_id: metadata.institution.institution_id, name: metadata.institution.name } : null });
        handler.destroy?.();
      },
      onExit: () => { resolve(null); handler.destroy?.(); },
    });
    handler.open();
  });
}

/** Plain-words lines for an ingest summary (preview or real run). */
export function summaryLines(s, dryRun) {
  if (!s) return [];
  const verb = dryRun ? "would be" : "were";
  const lines = [
    `${s.inserted || 0} new transaction(s) ${verb} added (to code on Expense Coding).`,
    `${s.matched_existing || 0} ${verb} matched to a row already in the CRM from a manual import (kept as is, coding untouched).`,
  ];
  if (s.already_in_crm) lines.push(`${s.already_in_crm} already came in from the feed before.`);
  if (s.before_start_date) lines.push(`${s.before_start_date} are dated before the start date (left to the manual imports).`);
  if (s.pending_skipped) lines.push(`${s.pending_skipped} are still pending at the bank (they come in once they post).`);
  if (s.other_accounts_skipped) lines.push(`${s.other_accounts_skipped} belong to accounts you chose not to import.`);
  if (s.removed_flagged) lines.push(`${s.removed_flagged} were removed by the bank and got a note (nothing deleted).`);
  if (s.changed_flagged) lines.push(`${s.changed_flagged} already in the CRM were changed by the bank and got a note (amounts not changed here).`);
  if (s.resent_moved) lines.push(`${s.resent_moved} were re-sent by the bank under a new id and matched to the row already here.`);
  if (s.warning) lines.push(s.warning);
  if (s.unreadable) lines.push(`${s.unreadable} could not be read and were skipped.`);
  if (s.update_status === "NOT_READY") lines.push("The bank is still preparing its history. Run the preview again in a few minutes.");
  return lines;
}
