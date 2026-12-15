// Document requirements — the "Missing documents" list on resident and staff pages.
//
// Everything is decided in the database: public.missing_resident_documents(resident_id) and
// public.missing_staff_documents(staff_id) are read-only and return nothing unless the overseer_rule switch
// 'document_requirements_enabled' is true AND the requirement row is active. This file only asks and normalizes.
// The switch ships OFF, so today the list never draws and no further request is made after the first one.
import { supabase } from "@/lib/supabaseClient";

export const DOCUMENT_REQUIREMENTS_SWITCH = "document_requirements_enabled";

export const MISSING_DOCUMENTS_KINDS = Object.freeze({
  resident: { rpc: "missing_resident_documents", arg: "p_resident_id" },
  staff: { rpc: "missing_staff_documents", arg: "p_staff_id" },
});

/** Turns the RPC's rows into a stable, display-ready list. Anything that is not an array is an empty list. */
export function normalizeMissingDocuments(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => r && typeof r === "object" && String(r.doc_type || "").trim() !== "")
    .map((r) => ({
      docType: String(r.doc_type),
      label: String(r.label || r.doc_type),
      sortOrder: Number.isFinite(Number(r.sort_order)) ? Number(r.sort_order) : 100,
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
}

/** Asks the database for the missing documents of one person. Throws the Supabase error unchanged. */
export async function fetchMissingDocuments(kind, id) {
  const def = MISSING_DOCUMENTS_KINDS[kind];
  if (!def || !id) return [];
  const { data, error } = await supabase.rpc(def.rpc, { [def.arg]: id });
  if (error) throw error;
  return normalizeMissingDocuments(data);
}

/** The switch, read through the database's own function (so the client never reads overseer_rule). */
export async function fetchDocumentRequirementsEnabled() {
  const { data, error } = await supabase.rpc("document_requirements_enabled");
  if (error) throw error;
  return data === true;
}
