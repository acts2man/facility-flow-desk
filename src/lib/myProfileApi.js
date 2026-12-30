// My Profile calls. Every one is a SECURITY DEFINER function (migration
// 20261231131500_my_profile_contact_tax.sql) that reads the REAL signed-in
// login and touches only that person's own staff and payee rows.
import { supabase } from "@/lib/supabaseClient";

/** logView false = the reminder's background check, which is not logged as a view of the record. */
export async function fetchMyProfile({ logView = true } = {}) {
  const { data, error } = await supabase.rpc("my_profile_get", { p_log_view: logView });
  if (error) throw error;
  return data || { linked: false };
}

export async function saveMyContact(args) {
  const { data, error } = await supabase.rpc("my_profile_save_contact", args);
  if (error) throw error;
  return data;
}

/** Makes a one-day W-9 link for the person's own payee record; the path comes back once. */
export async function openMyW9Form() {
  const { data, error } = await supabase.rpc("my_profile_open_w9_form");
  if (error) throw error;
  return data;
}

// Office (account administrators only; the database refuses anyone else).
export async function fetchLoginLinks() {
  const { data, error } = await supabase.rpc("my_profile_link_admin_list");
  if (error) throw error;
  return data || { logins: [], payees: [] };
}

export async function setLoginLink(userId, vendorId) {
  const { data, error } = await supabase.rpc("my_profile_link_set", { p_user_id: userId, p_vendor_id: vendorId });
  if (error) throw error;
  return data;
}

export async function clearLoginLink(userId) {
  const { data, error } = await supabase.rpc("my_profile_link_clear", { p_user_id: userId });
  if (error) throw error;
  return data;
}

/** A different administrator approves (or anyone declines) a waiting link. */
export async function approveLoginLink(userId, approve = true) {
  const { data, error } = await supabase.rpc("my_profile_link_approve", { p_user_id: userId, p_approve: approve });
  if (error) throw error;
  return data;
}
