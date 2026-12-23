// Weekly Insurance Check — every database and storage call the page makes, in
// one place. Each function throws the Supabase error unchanged; the page turns
// it into a plain sentence with explainCheckError().
//
// Nothing here writes a table directly: checks are recorded only through
// record_weekly_insurance_check() and reviewed only through mark_spot_check();
// PCP follow-ups are read and closed only through get_open_pcp_followups() /
// close_pcp_followup_home_gap() (all SECURITY DEFINER, role-checked in the
// database). Screenshots go to the
// private bucket and are shown through short-lived signed URLs only.
import { setLapseNoticeDate } from "@/lib/coverageLapseApi";
import { supabase } from "@/lib/supabaseClient";
import { base44 } from "@/api/base44Client";
import { PROOF_BUCKET, SIGNED_URL_SECONDS, VISIBILITY_CONFIG_KEY, REQUIRED_BOXES } from "@/lib/weeklyInsuranceCheck";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

/** The raw app_config value for the launch switch, or null when the key is missing. */
export async function fetchVisibilityConfig() {
  const data = unwrap(
    await supabase.from("app_config").select("value").eq("key", VISIBILITY_CONFIG_KEY).maybeSingle(),
  );
  return data?.value ?? null;
}

/** This week's list (one row per resident in scope). */
export async function fetchWorklist() {
  return unwrap(await supabase.rpc("get_weekly_insurance_worklist")) || [];
}

/** This week's recorded checks (who/when/outcome/screenshot), newest first. */
export async function fetchWeekChecks(weekStart) {
  if (!weekStart) return [];
  return unwrap(
    await supabase
      .from("weekly_insurance_check")
      .select("id, resident_id, checked_at, checked_by, outcome, lapse_event_id, screenshot_path, note, review_status, reviewed_by, reviewed_at, review_note, checklist_version, pcp_answer, pcp_note")
      .eq("week_start", weekStart)
      .order("checked_at", { ascending: false }),
  ) || [];
}

/** Display names for the given user ids, as { id: name }. */
export async function fetchUserNames(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return {};
  const rows = unwrap(
    await supabase.from("user_profile").select("id, display_name, first_name, last_name, email").in("id", unique),
  ) || [];
  const map = {};
  for (const u of rows) {
    const full = `${u.first_name || ""} ${u.last_name || ""}`.trim();
    map[u.id] = (u.display_name || "").trim() || full || u.email || "Unknown";
  }
  return map;
}

/** Upload one screenshot to the private bucket at an exact path (never overwrites). */
export async function uploadProof(path, file) {
  unwrap(
    await supabase.storage.from(PROOF_BUCKET).upload(path, file, {
      contentType: file.type,
      upsert: false,
      cacheControl: "0",
    }),
  );
  return path;
}

/** A short-lived link to view one screenshot. */
export async function signedProofUrl(path) {
  const data = unwrap(await supabase.storage.from(PROOF_BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS));
  return data?.signedUrl || null;
}

/**
 * Record this week's check. Returns the new check id. For "active", `boxes`
 * carries every REQUIRED_BOXES key and `pcpAnswer` / `pcpNote` the PCP answer;
 * the database refuses an incomplete one and raises any PCP task itself. For
 * "unable_to_verify" no checklist is sent (the database refuses one).
 */
export async function recordCheck({ residentId, outcome, screenshotPath, note, boxes, pcpAnswer, pcpNote, lapseEventId }) {
  const checklist = outcome === "active"
    ? {
        ...Object.fromEntries(REQUIRED_BOXES.map((b) => [`p_${b.key}`, boxes?.[b.key] === true])),
        p_pcp_answer: pcpAnswer || null,
        p_pcp_note: pcpAnswer && pcpAnswer !== "matches" ? (pcpNote || "").trim() || null : null,
      }
    : {};
  return unwrap(
    await supabase.rpc("record_weekly_insurance_check", {
      p_resident_id: residentId,
      p_outcome: outcome,
      p_screenshot_path: screenshotPath,
      p_note: note || null,
      ...(lapseEventId ? { p_lapse_event_id: lapseEventId } : {}),
      ...checklist,
    }),
  );
}

/** Open "Get PCP from home" follow-ups (role-checked in the database). */
export async function fetchOpenPcpFollowups() {
  return unwrap(await supabase.rpc("get_open_pcp_followups")) || [];
}

/** Close a due follow-up as "Home did not provide PCP" (note required). */
export async function closeFollowupHomeGap({ taskId, note }) {
  unwrap(await supabase.rpc("close_pcp_followup_home_gap", { p_task_id: taskId, p_note: note || null }));
}

/** True only for the listed spot checkers (Nina today). */
export async function fetchIsSpotChecker() {
  return !!unwrap(await supabase.rpc("is_weekly_insurance_spot_checker"));
}

/** Up to 10 random completed, unreviewed checks for the week (never the caller's own). */
export async function pickSpotChecks(weekStart) {
  return unwrap(await supabase.rpc("spot_check_pick_10", { p_week_start: weekStart })) || [];
}

/** Mark one check 'ok' or 'wrong' (a note is required for 'wrong'). */
export async function markSpotCheck({ checkId, result, note }) {
  unwrap(await supabase.rpc("mark_spot_check", { p_check_id: checkId, p_result: result, p_note: note || null }));
}

/**
 * The resident's open coverage lapse, reused if one exists, otherwise created
 * with the entered start date. Same columns the Insurance tab's lapse dialog
 * writes, but paused_billing is false and no billing record is touched here.
 * Returns the event id.
 */
export async function ensureOpenLapseEvent({ residentId, lapseStartDate, noticeDate, note, userEmail }) {
  const open = (await base44.entities.CoverageLapseEvent.filter({ resident_id: residentId, status: "open" })) || [];
  if (open.length) {
    // Fill in the notice date on an open lapse that has none; never overwrite one.
    await setLapseNoticeDate(open[0], noticeDate);
    return open[0].id;
  }
  const now = new Date().toISOString();
  const created = await base44.entities.CoverageLapseEvent.create({
    resident_id: residentId,
    payer_alias_id: null,
    payer_alias_canonical: null,
    payer_name: "Anthem Blue Cross (Medi-Cal)",
    status: "open",
    lapse_start_date: lapseStartDate,
    reason: "eligibility_lapsed",
    notes: note || null,
    reason_history: [{ reason: "eligibility_lapsed", notes: note || null, changed_at: now }],
    paused_billing: false,
    ...(noticeDate ? { notice_received_date: noticeDate } : {}),
    created_by: userEmail || "weekly-insurance-check",
  });
  return created.id;
}

/** Lapsed check: find or create the lapse event, then record the check linked to it. */
export async function recordLapsedCheck({ residentId, screenshotPath, note, lapseStartDate, noticeDate, userEmail }) {
  const lapseEventId = await ensureOpenLapseEvent({ residentId, lapseStartDate, noticeDate, note, userEmail });
  return recordCheck({ residentId, outcome: "lapsed", screenshotPath, note, lapseEventId });
}

/** Lapse start dates for the given event ids, as { eventId: "YYYY-MM-DD" }. */
export async function fetchLapseDates(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return {};
  const rows = unwrap(await supabase.from("coverage_lapse_event").select("id, lapse_start_date").in("id", unique)) || [];
  return Object.fromEntries(rows.map((r) => [r.id, r.lapse_start_date]));
}
