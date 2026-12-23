// Reads the LIC 602 / 603A / 625 expiration dates of a home's residents for the walkthrough (owner rule 2026-12-18).
// Read only, through the overseer's existing access: lic602_record / lic603_record / lic625_record each let her SELECT the
// rows of residents she can open (policy *_overseer_select, overseer_can_access_resident). Nothing is written here.
import { supabase } from "@/lib/supabaseClient";
import { FORM_DATE_TABLES, latestExpiry } from "@/lib/walkthroughFormDates";

/**
 * @param {string[]} residentIds the home's residents (from mar_check_home_residents)
 * @returns {Promise<object|null>} { lic602_record: { [residentId]: ymd|null }, ... }, or null when any read fails
 *   (then nothing is pre-marked and she checks the binder as before).
 */
export async function residentFormDatesApiRead(residentIds) {
  const ids = [...new Set((residentIds || []).filter(Boolean))];
  if (!ids.length) return null;
  try {
    const tables = [...new Set(Object.values(FORM_DATE_TABLES))];
    const res = await Promise.all(tables.map((t) => supabase.from(t).select("resident_id,expiration_date,created_at").in("resident_id", ids)));
    if (res.some((r) => r.error)) return null;
    const out = {};
    tables.forEach((t, i) => { out[t] = latestExpiry(res[i].data || []); });
    return out;
  } catch {
    return null;
  }
}
