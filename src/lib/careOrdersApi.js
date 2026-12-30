// Every call the Repositioning card makes. The tables have no client grant; these SECURITY DEFINER functions are the only door.
import { supabase } from "@/lib/supabaseClient";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

/** null when the database objects are not there yet, or this login may not read the resident's MAR. */
export async function readCareOrders(residentId) {
  const { data, error } = await supabase.rpc("care_order_read", { p_resident: residentId });
  if (error) return null;
  return data;
}

export async function answerCareReview(reviewId, answer, note) {
  return unwrap(await supabase.rpc("care_review_answer", { p_review: reviewId, p_answer: answer, p_note: note || null }));
}

export async function answerHospiceQuestion(residentId, answer, note) {
  return unwrap(await supabase.rpc("care_hospice_answer", { p_resident: residentId, p_answer: answer, p_note: note || null }));
}

export async function endCareOrder(orderId, note) {
  return unwrap(await supabase.rpc("care_order_end", { p_order: orderId, p_note: note }));
}

/**
 * Add the BEDRIDDEN health flag to a resident unless they already carry it.
 * The database trigger on resident_health_flag then puts the repositioning line on the MAR (once).
 * Returns true when a flag row was added.
 */
export async function ensureBedriddenFlag(residentId) {
  const { base44 } = await import("@/api/base44Client");
  const current = (await base44.entities.ResidentHealthFlag.filter({ resident_id: residentId })) || [];
  if (current.some((f) => String(f.health_flag_name || "").trim().toUpperCase() === "BEDRIDDEN")) return false;
  const catalog = (await base44.entities.HealthFlag.list()) || [];
  const flag = catalog.find((f) => String(f.name || "").trim().toUpperCase() === "BEDRIDDEN");
  if (!flag) throw new Error("The BEDRIDDEN health flag is not set up yet. Reload the page and try again.");
  await base44.entities.ResidentHealthFlag.create({ resident_id: residentId, health_flag_id: flag.id, health_flag_name: flag.name });
  return true;
}
