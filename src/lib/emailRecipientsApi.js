/**
 * Database calls for recipient suggestions and "Save as contact".
 * Rules live in the SQL (20261103140457_email_recipient_suggestions.sql);
 * pure helpers in src/lib/emailRecipients.js.
 */
import { supabase } from "@/lib/supabaseClient";
import { normalizeEmail } from "@/lib/emailRecipients";
import { filterAllColumns } from "@/lib/paginatedFetch";

/**
 * Ranked addresses from threads the signed-in user can open, plus saved
 * contacts. The database decides access (the same rules as the inbox).
 */
export async function fetchRecipientSuggestions(query, limit = 8) {
  const { data, error } = await supabase.rpc("email_recipient_suggestions", {
    p_query: query,
    p_limit: limit,
  });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

/** React Query key for fetchSavedContactEmails(). */
export const SAVED_CONTACT_EMAILS_KEY = ["saved-contact-emails"];

/** Lower-cased addresses of every saved contact (communication_contact). */
export async function fetchSavedContactEmails() {
  const rows = await filterAllColumns("CommunicationContact", "email", {});
  const out = new Set();
  for (const r of rows || []) {
    const e = normalizeEmail(r.email);
    if (e) out.add(e);
  }
  return out;
}

/**
 * Save one address as a contact. The database checks for an existing contact
 * with the same address first (case and spaces ignored) and never creates a
 * second one. Returns { status: "created" | "exists", id }.
 */
export async function saveContact(email, name = null) {
  const { data, error } = await supabase.rpc("save_communication_contact", {
    p_email: email,
    p_name: name || null,
  });
  if (error) throw error;
  return data;
}

/**
 * Save every address in `emails`. Never throws: an email that was already
 * sent must not look failed because a contact save failed.
 * @returns {{ created: string[], existed: string[], failed: string[] }}
 */
export async function saveContacts(emails, namesByEmail = {}) {
  const result = { created: [], existed: [], failed: [] };
  for (const raw of emails || []) {
    const email = normalizeEmail(raw);
    if (!email) continue;
    try {
      const r = await saveContact(email, namesByEmail[email] || null);
      if (r?.status === "created") result.created.push(email);
      else result.existed.push(email);
    } catch (err) {
      console.warn("[saveContacts] could not save", email, err);
      result.failed.push(email);
    }
  }
  return result;
}

/**
 * Ids of the given threads that have every typed word inside a message
 * (sender, recipients, subject, body). Only ids passed in can come back.
 */
export async function searchThreadsOnServer(query, { inboxType = null, departmentKey = null, departmentInboxId = null, limit = 200, offset = 0 } = {}) {
  if (!String(query || "").trim()) return [];
  const { data, error } = await supabase.rpc("communication_search_threads", {
    p_query: query,
    p_inbox_type: inboxType,
    p_department_key: departmentKey,
    p_department_inbox_id: departmentInboxId,
    p_limit: limit,
    p_offset: offset,
  });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}
