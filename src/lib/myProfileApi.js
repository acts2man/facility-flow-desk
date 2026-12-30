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

// Part 2 (migration 20261231162000): start date, days off left, report unavailability, my trainings.
async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}

export async function fetchMyProfileExtras() {
  return (await rpc("my_profile_extras")) || { linked: false };
}
export const proposeStartDate = (date) => rpc("my_profile_propose_start_date", { p_date: date });
export const reportUnavailable = ({ from, to, reason, note }) =>
  rpc("my_profile_report_unavailable", { p_from: from, p_to: to, p_reason: reason, p_note: note || null });
export const cancelUnavailable = (id) => rpc("my_profile_cancel_unavailable", { p_id: id });

// Office (account administrators; the make-up rule is executives only).
export const fetchOfficeList = () => rpc("my_profile_office_list");
export const confirmStartDate = (vendorId, date = null) =>
  rpc("my_profile_confirm_start_date", { p_vendor_id: vendorId, p_date: date });
export const setDaysOff = (vendorId, days) => rpc("my_profile_set_days_off", { p_vendor_id: vendorId, p_days: days });
export const setMakeUpDeadline = (value) => rpc("my_profile_set_make_up_deadline", { p_value: value });
