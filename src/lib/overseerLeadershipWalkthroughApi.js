// Leadership walkthrough view: the only two reads that are not an RPC already wrapped in overseerPortalApi.js.
// Read-only. Nothing here writes a row or an object.
import { supabase } from "@/lib/supabaseClient";
import { PHOTO_BUCKET } from "@/lib/overseerPortalApi";
import { overseerNamesForHome } from "@/lib/overseerLeadershipWalkthroughLogic";

export const PHOTO_URL_SECONDS = 60 * 30;

/**
 * Signed URL for one photo in the private walkthrough-photos bucket.
 * Storage's own read policy (overseer_can_read_photo) decides: leadership may read photos of non-practice walkthroughs.
 * Returns { ok: true, url } or { ok: false } - never throws.
 */
export async function signedPhotoUrl(path) {
  try {
    if (!path) return { ok: false };
    const { data, error } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrl(path, PHOTO_URL_SECONDS);
    if (error || !data?.signedUrl) return { ok: false };
    return { ok: true, url: data.signedUrl };
  } catch {
    return { ok: false };
  }
}

/** Names of the overseer(s) assigned to a home. Returns { ok, names } - an empty list is a normal answer. */
export async function loadHomeOverseers(facilityId) {
  try {
    if (!facilityId) return { ok: true, names: [] };
    const [acc, asg] = await Promise.all([
      supabase.from("user_facility_access").select("user_id,user_email").eq("facility_id", facilityId),
      supabase.from("functional_assignment").select("user_email,assigned_role").eq("assigned_role", "home_overseer"),
    ]);
    if (acc.error || asg.error) return { ok: false, names: [] };
    const ids = [...new Set((acc.data || []).map((r) => r.user_id).filter(Boolean))];
    let profiles = [];
    if (ids.length) {
      const p = await supabase.from("user_profile").select("id,email,first_name,last_name").in("id", ids);
      if (p.error) return { ok: false, names: [] };
      profiles = p.data || [];
    }
    return { ok: true, names: overseerNamesForHome(acc.data, asg.data, profiles) };
  } catch {
    return { ok: false, names: [] };
  }
}
