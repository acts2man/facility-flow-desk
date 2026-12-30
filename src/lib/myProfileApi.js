// My Profile calls. Every one is a SECURITY DEFINER function (migration
// 20261231131500_my_profile_contact_tax.sql) that reads the REAL signed-in
// login and touches only that person's own staff and payee rows.
import { supabase } from "@/lib/supabaseClient";

export async function fetchMyProfile() {
  const { data, error } = await supabase.rpc("my_profile_get");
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
