/**
 * Database calls for shared inbox folders and rules. Reads go through row
 * security (only people who can open that inbox see its folders); every change
 * is a function that checks the same access again.
 */
import { supabase } from "@/lib/supabaseClient";

export const SHARED_FOLDERS_KEY = ["communication-shared-folders"];
export const SHARED_FILINGS_KEY = ["communication-shared-filings"];
export const FOLDER_RULES_KEY = ["communication-folder-rules"];

// These three tables are not in the entity layer's table list (src/api/supabaseEntities.js KNOWN_TABLES), so
// base44.entities.* would quietly return an empty list. Read them straight from Supabase, in pages of 1000
// (PostgREST's cap), ordered by each table's own key (communication_shared_thread_folder has no id column).
async function readAll(table, orderColumn) {
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from(table).select("*").order(orderColumn, { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw new Error(error.message || "Could not load folders");
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}
export const fetchSharedFolders = () => readAll("communication_shared_folder", "id");
export const fetchSharedFilings = () => readAll("communication_shared_thread_folder", "thread_id");
export const fetchFolderRules = () => readAll("communication_folder_rule", "id");

async function call(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message || "Could not save");
  return data;
}

export const createSharedFolder = (departmentKey, name, parentId = null) =>
  call("shared_folder_create", { p_department_key: departmentKey, p_name: name, p_parent_id: parentId });
export const adoptPersonalFolder = (personalFolderId, departmentKey) =>
  call("shared_folder_adopt_personal", { p_personal_folder_id: personalFolderId, p_department_key: departmentKey });
export const renameSharedFolder = (id, name) => call("shared_folder_rename", { p_folder_id: id, p_name: name });
export const deleteSharedFolder = (id) => call("shared_folder_delete", { p_folder_id: id });
export const previewRule = (folderId, field, value) =>
  call("shared_rule_preview", { p_folder_id: folderId, p_field: field, p_value: value });
export const createRule = (folderId, field, value, applyExisting = false) =>
  call("shared_rule_create", { p_folder_id: folderId, p_field: field, p_value: value, p_apply_existing: applyExisting });
export const applyRule = (ruleId) => call("shared_rule_apply", { p_rule_id: ruleId });
export const setRuleEnabled = (ruleId, enabled) => call("shared_rule_set_enabled", { p_rule_id: ruleId, p_enabled: enabled });
export const deleteRule = (ruleId) => call("shared_rule_delete", { p_rule_id: ruleId });
