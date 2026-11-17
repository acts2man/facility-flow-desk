// The only place the browser reads the AI Developer's assessment and the automatic-assessment switch.
import { supabase } from "@/lib/supabaseClient";

const call = async (fn, args) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data;
};

export const fetchAssessment = (threadId) => call("ai_developer_assessment_get", { p_thread_id: threadId });
export const fetchAssessConfig = () => call("ai_developer_assess_get_config");
export const setAssessConfig = ({ enabled, maxPerDay = null, minAgeMinutes = null }) =>
  call("ai_developer_assess_set_config", { p_enabled: enabled, p_max_per_day: maxPerDay, p_min_age_minutes: minAgeMinutes });
export const clearAssessBlock = (threadId) => call("ai_developer_assess_unblock", { p_thread_id: threadId });
