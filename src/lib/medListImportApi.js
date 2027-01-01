// Medication list upload + review: every call the MAR tab card makes. Nothing here writes a table: reads go through row security
// (select for MAR editors and the home's overseer); the only writers are the SECURITY DEFINER functions of migration
// 20261224041700 and the edge function read-med-list, which saves proposals and never touches public.medication.
import { supabase } from "@/lib/supabaseClient";
import { shrinkImage } from "@/lib/photoShrink";
import { MED_LIST_BUCKET, MED_LIST_MAX_BYTES, listPath } from "@/lib/medListReview";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

/** True only while the owner has AI list reading switched on (database rule). Any error means off: the button stays hidden. */
export async function medListReadEnabled() {
  const { data, error } = await supabase.rpc("med_list_read_enabled");
  return !error && data === true;
}

/** Upload (images over the size limit are shrunk first) and ask the AI to read it. Resolves { ok, import_id } or { ok:false, reason }. */
export async function uploadAndReadList(residentId, file, scope) {
  let body = file;
  let mime = file.type;
  if (file.type !== "application/pdf" && file.size > MED_LIST_MAX_BYTES) {
    body = await shrinkImage(file);
    mime = "image/jpeg";
  }
  const path = listPath(residentId, crypto.randomUUID(), mime);
  if (!path) return { ok: false, reason: "unsupported_file" };
  unwrap(await supabase.storage.from(MED_LIST_BUCKET).upload(path, body, { contentType: mime, upsert: false, cacheControl: "0" }));
  const { data, error } = await supabase.functions.invoke("read-med-list", {
    body: { resident_id: residentId, file_path: path, file_name: file.name || null, list_scope: scope },
  });
  if (error) {
    // A non-2xx answer carries the reason in its body.
    try {
      const j = await error.context?.json?.();
      if (j?.reason) return { ok: false, reason: j.reason };
    } catch { /* fall through */ }
    return { ok: false, reason: "unexpected" };
  }
  return data?.ok ? { ok: true, import_id: data.import_id, line_count: data.line_count } : { ok: false, reason: data?.reason || "unexpected" };
}

/** The resident's lists (newest first) with their lines. [] when the database objects are not there yet. */
export async function fetchLists(residentId) {
  const { data: imports, error } = await supabase
    .from("med_list_import")
    .select("id, requested_at, file_name, list_scope, status, failure_reason, doc_summary, list_date, line_count, closed_at")
    .eq("resident_id", residentId).order("requested_at", { ascending: false }).limit(10);
  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") return [];
    throw error;
  }
  if (!imports?.length) return [];
  const { data: lines, error: lErr } = await supabase
    .from("med_list_import_line").select("*").in("import_id", imports.map((i) => i.id)).order("line_no");
  if (lErr) throw lErr;
  return imports.map((i) => {
    const ls = (lines || []).filter((l) => l.import_id === i.id);
    return { ...i, lines: ls, pending: ls.filter((l) => l.decision === "pending").length };
  });
}

export async function decideLine(lineId, decision) {
  return unwrap(await supabase.rpc("med_list_line_decide", { p_line_id: lineId, p_decision: decision }));
}

export async function closeList(importId) {
  return unwrap(await supabase.rpc("med_list_import_close", { p_import_id: importId }));
}

/** A 5-minute signed link to the stored file (MAR editors only). */
export async function listFileUrl(importId) {
  const { data: row, error } = await supabase.from("med_list_import").select("file_path").eq("id", importId).single();
  if (error) throw error;
  const { data, error: sErr } = await supabase.storage.from(MED_LIST_BUCKET).createSignedUrl(row.file_path, 300);
  if (sErr) throw sErr;
  return data.signedUrl;
}
