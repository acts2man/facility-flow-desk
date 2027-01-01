import React from "react";
import Communications from "@/pages/Communications";

/**
 * /team-chat: Internal Chat and nothing else. The Administrator Overseer opens chat here; she has no route to the shared email
 * inboxes (/communications is not on her route list). The page is the ordinary Communications screen in chat-only mode, so chat
 * works exactly as it does for everyone else (people, groups, files, mentions, unread counts), and no email thread, folder,
 * contact, draft or compose window is loaded or shown.
 */
export default function TeamChat() {
  return <Communications chatOnly />;
}
