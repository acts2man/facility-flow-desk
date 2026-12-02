// The only two calls behind the assistant panel's "the AI developer has a
// question" prompt. Split from aiDeveloperQuestion.js so the rules can be
// imported and tested without the browser-only Supabase client.
import { supabase } from "@/lib/supabaseClient";
import { postReply } from "@/components/support/supportApi";
import { answerBody, validateAnswer } from "@/lib/aiDeveloperQuestion";

/**
 * The caller's own tickets where the AI Developer asked them something and is
 * still waiting. Reporter-scoped inside the database on the real auth.uid()
 * (migration 20261202201500) - there is no argument, so this cannot be asked
 * on anybody else's behalf.
 *
 * Never throws: the assistant panel must render whether or not this answers,
 * and a missing function (migration not applied yet) is simply "no question".
 */
export async function fetchMyOpenQuestions() {
  try {
    const { data, error } = await supabase.rpc("ai_dev_my_open_question");
    if (error) return [];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

/**
 * Answer it. This is the ORDINARY ticket reply - the same insert the /support
 * reply box makes - so `trg_ai_dev_reporter_reply_resumes_work` fires and
 * queues the reassessment with no second write path to keep in step. The answer
 * text is sent exactly as typed.
 */
export async function answerOpenQuestion({ ticketId, user, text }) {
  const { ok, problem } = validateAnswer(text);
  if (!ok) throw new Error(problem);
  if (!ticketId) throw new Error("No ticket to answer.");
  return postReply({ ticketId, user, body: answerBody(text) });
}
