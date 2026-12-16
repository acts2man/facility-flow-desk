/**
 * chatTracker — the pure rules behind the Chat Tracker section of
 * /ai-developer. No imports, so the tests can read them without a browser.
 *
 * The CRM is the source of truth for who holds a chat. The Claude artifact only
 * DISPLAYS a stamp, written back to it by a Claude session, because the CRM
 * cannot reach the artifact's database. So `engagement` is authoritative and
 * `stamp_state` is "what the artifact currently shows" -- the gap between them
 * is the sync backlog, and the section says so rather than hiding it.
 */

export const ENGAGEMENTS = ["engaged", "available", "paused_by_owner", "closed"];

export const ENGAGEMENT_TEXT = {
  engaged: "AI developer working",
  available: "Not picked up",
  paused_by_owner: "You took it back",
  closed: "Closed",
};

export const ENGAGEMENT_TONE = {
  engaged: "teal",
  available: "slate",
  paused_by_owner: "amber",
  closed: "slate",
};

/** Chat statuses that are not work, so the agent is never offered them. */
export const NOT_WORK = ["done", "moved"];

export const CHAT_STATUS_TEXT = {
  decision: "Waiting on a decision",
  working: "Working on it",
  merge: "Waiting on a merge or check",
  hold: "On hold",
  moved: "Continued elsewhere",
  done: "Finished",
};

/**
 * Which action a row offers. One action per row, so there is never a question
 * of which button applies.
 *
 * @returns {{ action: "engage"|"disengage"|"reengage"|null, label: string|null, why: string|null }}
 */
export function rowAction(row) {
  const e = row?.engagement;
  if (e === "engaged") {
    return { action: "disengage", label: "Take it back", why: null };
  }
  if (e === "paused_by_owner") {
    return { action: "reengage", label: "Hand back to AI", why: null };
  }
  if (e === "closed") {
    return { action: null, label: null, why: "This chat is closed." };
  }
  if (NOT_WORK.includes(row?.chat_status)) {
    return {
      action: null,
      label: null,
      why: `The chat is marked ${CHAT_STATUS_TEXT[row.chat_status] || row.chat_status}, so there is nothing to pick up.`,
    };
  }
  return { action: "engage", label: "Let the AI work it", why: null };
}

/** What the artifact is showing, in plain words. */
export function stampText(row) {
  if (!row) return "";
  if (row.stamp_state == null) return "Not shown in the tracker yet";
  if (row.stamp_current) return "Shown in the tracker";
  return `Tracker still shows "${ENGAGEMENT_TEXT[row.stamp_state] || row.stamp_state}"`;
}

/** Order: work the AI holds, then what it could pick up, then yours, then done. */
export function sortRows(rows) {
  const rank = { engaged: 0, available: 1, paused_by_owner: 2, closed: 3 };
  return [...(rows || [])].sort((a, b) => {
    const r = (rank[a?.engagement] ?? 9) - (rank[b?.engagement] ?? 9);
    if (r !== 0) return r;
    return String(b?.last_active || "").localeCompare(String(a?.last_active || ""));
  });
}

/** Only claude.ai links are ever rendered as links. */
export function safeChatUrl(url) {
  return /^https:\/\/claude\.ai\//.test(String(url || "")) ? String(url) : "";
}

/**
 * A disengage reason is optional, but a blank one is stored as nothing rather
 * than an empty string, so "no reason given" and "" are not two states.
 */
export function cleanReason(text) {
  const t = String(text ?? "").trim();
  return t ? t.slice(0, 500) : null;
}
