// The only calls the Maintenance Payouts page and the maintenance log make for the payout queue (migration 20261231063700).
import { supabase } from "@/lib/supabaseClient";

async function rpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  if (data && data.ok === false) throw new Error(data.error || "That did not work.");
  return data;
}

export const fetchMaintenancePayoutQueue = async (paidDays = 0) =>
  (await rpc("maintenance_payout_queue", { p_paid_days: paidDays }))?.items || [];

export const listMaintenanceVendors = async () => (await rpc("maintenance_vendor_pick_list")) || [];

export const setMaintenanceVendorPayMethod = (vendorId, method) =>
  rpc("maintenance_vendor_set_pay_method", { p_vendor_id: vendorId, p_method: method || null });

/** Dry run first, then the real write, so a refusal is shown before anything is saved. */
export async function markMaintenancePaid({ kind, id, method, payDate, reference }) {
  const args = { p_kind: kind, p_id: id, p_method: method, p_pay_date: payDate, p_reference: reference || null };
  await rpc("maintenance_payout_mark_paid", { ...args, p_dry_run: true });
  return rpc("maintenance_payout_mark_paid", { ...args, p_dry_run: false });
}

export const reopenMaintenancePaid = ({ kind, id, reason }) =>
  rpc("maintenance_payout_reopen", { p_kind: kind, p_id: id, p_reason: reason });
