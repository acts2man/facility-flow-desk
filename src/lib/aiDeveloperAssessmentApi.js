// The only place the browser reads the AI Developer's assessment and the automatic-assessment switch.
import { supabase } from "@/lib/supabaseClient";

const call = async (fn, args) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data;
};

export const fetchAssessment = (threadId) => call("ai_developer_assessment_get", { p_thread_id: threadId });
export const fetchTicketReassessment = (ticketId) => call("ai_developer_ticket_reassessment_get", { p_ticket_id: ticketId });
export const fetchTicketProtectionReview = (ticketId) =>
  call("ai_developer_ticket_protection_review", { p_ticket_id: ticketId });
export const fetchAssessConfig = () => call("ai_developer_assess_get_config");
export const setAssessConfig = ({ enabled, maxPerDay = null, minAgeMinutes = null }) =>
  call("ai_developer_assess_set_config", { p_enabled: enabled, p_max_per_day: maxPerDay, p_min_age_minutes: minAgeMinutes });
export const clearAssessBlock = (threadId) => call("ai_developer_assess_unblock", { p_thread_id: threadId });
export const requestReassessment = ({ threadId, revision, reason, reconsiderProtection }) =>
  call("ai_developer_request_reassessment", {
    p_thread_id: threadId, p_expected_revision: revision, p_reason: reason,
    p_reconsider_assessment_protection: reconsiderProtection,
  });

// Automatic implementation (Stage C). Two separate switches on purpose: dispatching the work is one decision, letting the
// release gate merge it without a click is another, and reporting back to the person who filed the ticket is a third.
export const fetchImplementConfig = () => call("ai_developer_implement_get_config");
export const setImplementConfig = ({ enabled, maxPerDay = null, releaseAuto = null, reportToReporter = null }) =>
  call("ai_developer_implement_set_config", { p_enabled: enabled, p_max_per_day: maxPerDay, p_release_auto: releaseAuto, p_report_to_reporter: reportToReporter });
