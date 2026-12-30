// Anthem claim batches: every database call the page makes. Only the SECURITY DEFINER functions of
// migration 20261231181500_recup_claim_batches.sql; no table is read or written directly (they have no client grant).
import { supabase } from "@/lib/supabaseClient";

function unwrap({ data, error }) {
  if (error) throw error;
  if (data && data.ok === false) throw new Error(data.error || "The claim batch step was refused.");
  return data;
}

export const fetchClaimSettings = async () => unwrap(await supabase.rpc("recup_claim_settings"));
export const saveClaimSetting = async (key, value) =>
  unwrap(await supabase.rpc("recup_claim_setting_save", { p_key: key, p_value: value }));
export const previewClaims = async (from, to) =>
  unwrap(await supabase.rpc("recup_claim_preview", { p_from: from, p_to: to }));
export const saveMemberDiagnosis = async (trackId, codes) =>
  unwrap(await supabase.rpc("recup_claim_member_save", { p_track_id: trackId, p_codes: codes }));
export const createClaimBatch = async (from, to, dryRun) =>
  unwrap(await supabase.rpc("recup_claim_batch_create", { p_from: from, p_to: to, p_dry_run: dryRun }));
export const fetchClaimBatches = async () => unwrap(await supabase.rpc("recup_claim_batches")) || [];
export const fetchClaimBatch = async (id) => unwrap(await supabase.rpc("recup_claim_batch_get", { p_batch: id }));
export const reviewClaimBatch = async (id) => unwrap(await supabase.rpc("recup_claim_batch_review", { p_batch: id }));
export const exportClaimBatch = async (id) => unwrap(await supabase.rpc("recup_claim_batch_export", { p_batch: id }));
export const voidClaimBatch = async (id, reason) =>
  unwrap(await supabase.rpc("recup_claim_batch_void", { p_batch: id, p_reason: reason }));
export const markClaimBatchDownloaded = async (id) =>
  unwrap(await supabase.rpc("recup_claim_batch_mark_downloaded", { p_batch: id }));
