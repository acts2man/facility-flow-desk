import { readIssue, readIssueComments, readIssueEvents, retireUnclaimedIssue } from "./githubApp.ts";

export const ASSESSMENT_RETRY_DELAY_MS = 15 * 60_000;

export function canRetryAssessment(link: {
  kind?: string; status?: string; sent_at?: string; last_event_at?: string;
  issue_number?: number; pr_number?: number;
}, now = Date.now()) {
  const sentAt = Date.parse(link.sent_at ?? link.last_event_at ?? "");
  return link.kind === "assess" && link.status === "sent" && !link.pr_number
    && Number.isSafeInteger(link.issue_number) && Number(link.issue_number) > 0
    && now - sentAt >= ASSESSMENT_RETRY_DELAY_MS;
}

export async function retryAssessment(
  fetcher: typeof fetch, token: string, issue: number,
  recordClosure: (actor: string) => Promise<unknown>,
) {
  const [current, events, comments] = await Promise.all([
    readIssue(fetcher, token, issue), readIssueEvents(fetcher, token, issue),
    readIssueComments(fetcher, token, issue),
  ]);
  const hasActivity = comments.length > 0 || events.some(event =>
    event.event === "labeled" && event.label?.startsWith("care-hub:") && event.label !== "care-hub:approved");
  if (hasActivity || current.labels.some(label => label !== "care-hub:approved")) return false;
  const actor = await retireUnclaimedIssue(fetcher, token, issue);
  if (!actor) return false;
  await recordClosure(actor);
  return true;
}
