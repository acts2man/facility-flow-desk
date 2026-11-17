// The AI Developer's assessment for one ticket (or one engineering thread). Read-only.
//
// It is fetched separately from the ticket because it is produced out of band - a Claude Code run posts it to the GitHub issue
// and a webhook records it - so the ticket row does not change when it arrives. Polling is slow on purpose: an assessment takes
// minutes, not seconds, and this screen is open while someone reads the ticket.
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

export function useTicketAssessment(ticketId, { enabled = true } = {}) {
  const q = useQuery({
    queryKey: ["ticket-assessment", ticketId],
    enabled: !!ticketId && enabled,
    refetchInterval: 60000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("ai_developer_assessment")
        .select("thread_id,intent,classification,recommendation,protected_area,confidence,modules,tables,requirements,acceptance_criteria,cross_module_risks,regression_tests,questions,evidence,summary,revision,updated_at")
        .eq("ticket_id", ticketId)
        .maybeSingle();
      // A reader who is not the thread's owner simply sees nothing (row level security), which is not an error.
      if (error && error.code !== "PGRST116") throw error;
      return data ?? null;
    },
  });
  return q.data ?? null;
}
