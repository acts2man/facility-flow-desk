import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { fetchMyOpenQuestions } from "@/lib/aiDeveloperQuestionApi";
import { pickQuestion, otherQuestionCount } from "@/lib/aiDeveloperQuestion";

/**
 * Does the AI Developer have a question waiting for the person at the keyboard?
 *
 * One request, keyed on the real signed-in user, refreshed while the tab is
 * open so an answer given on /support clears the prompt here too. Signed out,
 * or while impersonating somebody, it asks nothing at all: the database scopes
 * on the REAL auth.uid(), so a "view as" session would otherwise show Troy's
 * own questions under somebody else's name.
 */
export function useMyOpenQuestion() {
  const { user, isImpersonating } = useAuth();
  const enabled = Boolean(user?.id) && !isImpersonating;

  const { data = [], refetch, isLoading } = useQuery({
    queryKey: ["ai-developer", "my-open-question", user?.id || null],
    queryFn: fetchMyOpenQuestions,
    enabled,
    staleTime: 60_000,
    refetchInterval: 120_000,
    refetchOnWindowFocus: true,
  });

  return {
    question: enabled ? pickQuestion(data) : null,
    otherCount: enabled ? otherQuestionCount(data) : 0,
    isLoading: enabled && isLoading,
    refetch,
  };
}

export default useMyOpenQuestion;
