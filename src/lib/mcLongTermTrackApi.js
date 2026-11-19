/**
 * MasterCare Long-Term track — every database call the card makes, in one
 * place. Follows the shape of src/lib/weeklyInsuranceCheckApi.js.
 *
 * NOTHING HERE TOUCHES A TABLE. `mc_lt_track`, `mc_lt_track_event` and
 * `mc_lt_escalation_rule` are RLS-on with no client policy and no grant to
 * `authenticated` (migration 20261118145747), so a `supabase.from(...)` call
 * against them is refused with 42501 anyway. The six SECURITY DEFINER RPCs
 * below are the only way in, and each checks the caller's role AND that the
 * lead is MasterCare Long-Term before it does anything.
 * `mcLongTermTrackApi.test.js` fails if this file names any other RPC or uses
 * `supabase.from` / `.storage` at all.
 *
 * EVERY MUTATOR RUNS THE DRY RUN FIRST. The RPCs each take `p_dry_run`; a dry
 * run performs every check and writes nothing. Calling it first means a refusal
 * (wrong stage, wrong order, already recorded) is raised before anything is
 * written, and the card can show the database's own sentence. The real call
 * follows only when the dry run passed.
 *
 * Errors are thrown unchanged; the card turns them into a sentence with
 * explainTrackError() in src/lib/mcLongTermTrackView.js.
 */
import { supabase } from "@/lib/supabaseClient";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

/** One RPC, dry run first: the refusal is raised before anything is written. */
async function dryThenReal(rpc, args) {
  unwrap(await supabase.rpc(rpc, { ...args, p_dry_run: true }));
  return unwrap(await supabase.rpc(rpc, { ...args, p_dry_run: false }));
}

// ── read ─────────────────────────────────────────────────────────────────────

/**
 * The lead's track and its events (newest first), as
 * `{ ok, exists, track, events }`. `exists: false` means no track has been
 * started for this lead yet.
 */
export async function fetchTrack(leadId) {
  return unwrap(await supabase.rpc("mc_lt_track_get", { p_lead_id: leadId }));
}

// ── write ────────────────────────────────────────────────────────────────────

/** Start the track at Verify Eligibility. Idempotent in the database. */
export async function startTrack(leadId) {
  return dryThenReal("mc_lt_track_start", { p_lead_id: leadId });
}

/**
 * What `mc_lt_track_advance` WOULD do — every check, no write. Used to fill the
 * confirm step, so a blocker is shown before the person commits.
 */
export async function previewAdvance(leadId, toStage) {
  return unwrap(
    await supabase.rpc("mc_lt_track_advance", {
      p_lead_id: leadId,
      p_to_stage: toStage,
      p_dry_run: true,
    }),
  );
}

/** Move the track forward one stage. */
export async function advanceStage(leadId, toStage) {
  return dryThenReal("mc_lt_track_advance", { p_lead_id: leadId, p_to_stage: toStage });
}

/**
 * Record the MasterCare Care Navigator. Name required; phone and email
 * optional. The database validates the email's shape and refuses the save
 * before the Submit Wrap Packet stage.
 */
export async function recordNavigator({ leadId, name, phone, email }) {
  return dryThenReal("mc_lt_record_navigator", {
    p_lead_id: leadId,
    p_name: name,
    p_phone: phone || null,
    p_email: email || null,
  });
}

/** Log one follow-up attempt. The note is required by the database. */
export async function logAttempt(leadId, notes) {
  return dryThenReal("mc_lt_log_attempt", { p_lead_id: leadId, p_notes: notes });
}

/**
 * Record a decision: 'referral_accepted', 'wrap_submitted' or 'wrap_approved'.
 * Either Resident Services or placement may record any of them; the database
 * stamps who and when, and refuses one recorded out of order or twice.
 */
export async function recordDecision(leadId, kind) {
  return dryThenReal("mc_lt_record_decision", { p_lead_id: leadId, p_kind: kind });
}
