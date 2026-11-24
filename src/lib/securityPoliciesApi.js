/**
 * Security Policies — every database call the page makes, in one place.
 *
 * Reads go straight to the two tables. That is safe because the database
 * decides who gets rows: both tables have row security with one SELECT policy
 * (public.is_security_policy_exec()), so a caller who is not an executive gets
 * zero rows (or 42501 when logged out), whatever this file asks for.
 *
 * The ONLY write is the SECURITY DEFINER function security_policy_save(): it
 * checks the editor allow-list (Troy and Nina), copies the previous text into security_policy_version, then
 * saves the new text as version + 1. No client role has an INSERT / UPDATE /
 * DELETE grant on either table. securityPolicies.test.js fails if this file
 * ever writes to a table directly.
 */
import { supabase } from "@/lib/supabaseClient";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

const LIST_COLUMNS = "id, slug, title, effective_date, owner_name, version, updated_at, visibility";

/** All policies by title, without the (large) text. */
export async function listPolicies() {
  return unwrap(
    await supabase.from("security_policy").select(LIST_COLUMNS).order("title", { ascending: true }),
  ) || [];
}

/** One policy with its text. Returns null when it does not exist (or is not visible). */
export async function getPolicy(id) {
  const rows = unwrap(await supabase.from("security_policy").select("*").eq("id", id).limit(1));
  return rows?.[0] || null;
}

/** The older versions of one policy, newest first. */
export async function listVersions(policyId) {
  return unwrap(
    await supabase
      .from("security_policy_version")
      .select("id, policy_id, version, title, body, effective_date, change_note, saved_at, saved_by, saved_by_login, saved_view_as, visibility")
      .eq("policy_id", policyId)
      .order("version", { ascending: false }),
  ) || [];
}

/**
 * Save a new version. `expectedVersion` is the version the person was editing;
 * the database refuses (40001) if someone saved in between.
 */
export async function savePolicy({ id, title, body, effectiveDate, changeNote, expectedVersion, visibility, viewAsUserId = null }) {
  return unwrap(
    await supabase.rpc("security_policy_save", {
      p_policy_id: id,
      p_title: title,
      p_body: body,
      p_effective_date: effectiveDate || null,
      p_change_note: changeNote,
      p_expected_version: expectedVersion,
      p_visibility: visibility,
      // Reported for the audit trail only; the database always records the real login itself.
      p_view_as_user_id: viewAsUserId || null,
    }),
  );
}

/**
 * What this login may do, straight from the database: { executive, editor, visible }.
 * `visible` is how many documents row security lets THIS caller read, so a
 * technical-only library reads as 0 for Mark and Javier.
 */
export async function getPolicyAccess() {
  return unwrap(await supabase.rpc("security_policy_my_access"));
}

/** id -> "First Last" for the audit lines an editor sees. A name that cannot be read falls back to the id. */
export async function listUserNames(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (unique.length === 0) return {};
  const { data, error } = await supabase.from("user_profile").select("id, first_name, last_name, email").in("id", unique);
  if (error) return {};
  return Object.fromEntries((data || []).map((u) => [u.id, [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email || u.id]));
}
