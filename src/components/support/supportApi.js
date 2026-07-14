// Help Desk data layer. All reads/writes go through the shared Supabase client
// singleton. RLS on these tables is authenticated_all, so ordinary
// authenticated inserts/selects work — no service role needed.
//
// The DB handles ticket_number, updated_at, and audit logging via triggers.
// The client ONLY inserts columns it owns; never set ticket_number here.
import { supabase } from "@/lib/supabaseClient";

// Best-effort app version for the environment snapshot. Never throws; returns
// undefined when nothing is exposed by the build.
function readAppVersion() {
  try {
    if (typeof import.meta !== "undefined" && import.meta.env) {
      return import.meta.env.VITE_APP_VERSION || import.meta.env.VITE_COMMIT_SHA || undefined;
    }
  } catch {
    /* ignore */
  }
  if (typeof window !== "undefined" && window.__APP_VERSION__) return window.__APP_VERSION__;
  return undefined;
}

// Silently capture the browser/environment context at submit time.
export function captureEnvironment() {
  if (typeof window === "undefined") return {};
  return {
    userAgent: window.navigator?.userAgent,
    viewport: { w: window.innerWidth, h: window.innerHeight },
    url: window.location?.href,
    appVersion: readAppVersion(),
    submittedAt: new Date().toISOString(),
  };
}

// Capture page context — the reporter's role and where they came from. We fall
// back to document.referrer when no in-app route was tracked.
export function capturePageContext({ role, lastRoute } = {}) {
  const referrerPath =
    lastRoute ||
    (typeof document !== "undefined" && document.referrer ? document.referrer : undefined);
  return {
    role: role || null,
    referrerPath: referrerPath || null,
  };
}

// Create a ticket + its opening thread message.
// `user` is the effective auth user ({ id, email, full_name, ... }).
// Returns the inserted support_ticket row (including trigger-assigned
// ticket_number).
export async function createTicket({ user, category, subject, description, priority, role, lastRoute }) {
  const reporterName =
    user?.full_name ||
    [user?.first_name, user?.last_name].filter(Boolean).join(" ") ||
    user?.email ||
    null;

  const insertRow = {
    reporter_id: user?.id || null,
    reporter_email: user?.email || null,
    reporter_name: reporterName,
    category: category || null,
    subject,
    description: description || null,
    priority: priority || "normal",
    // status defaults to 'open' at the DB level; set explicitly for clarity.
    status: "open",
    environment: captureEnvironment(),
    page_context: capturePageContext({ role, lastRoute }),
  };

  const { data: ticket, error } = await supabase
    .from("support_ticket")
    .insert(insertRow)
    .select()
    .single();

  if (error) throw error;

  // Opening thread entry — the description as the first user message.
  const { error: msgError } = await supabase.from("ticket_message").insert({
    ticket_id: ticket.id,
    author_kind: "user",
    author_id: user?.id || null,
    author_email: user?.email || null,
    author_name: reporterName,
    kind: "message",
    body: description || subject,
    is_internal: false,
  });

  // A missing opening message shouldn't strand the ticket; surface it but keep
  // the created ticket so the caller can still route into it.
  if (msgError) {
    return { ticket, openingMessageError: msgError };
  }

  return { ticket };
}

// Tickets reported by the current user, newest activity first.
export async function fetchMyTickets(userId) {
  if (!userId) return [];
  const { data, error } = await supabase
    .from("support_ticket")
    .select("*")
    .eq("reporter_id", userId)
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return data || [];
}

// Single ticket by id.
export async function fetchTicket(ticketId) {
  const { data, error } = await supabase
    .from("support_ticket")
    .select("*")
    .eq("id", ticketId)
    .single();
  if (error) throw error;
  return data;
}

// Public (non-internal) thread messages for a ticket, oldest first.
export async function fetchTicketMessages(ticketId) {
  const { data, error } = await supabase
    .from("ticket_message")
    .select("*")
    .eq("ticket_id", ticketId)
    .eq("is_internal", false)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data || [];
}

// Post a user reply onto a ticket thread.
export async function postReply({ ticketId, user, body }) {
  const authorName =
    user?.full_name ||
    [user?.first_name, user?.last_name].filter(Boolean).join(" ") ||
    user?.email ||
    null;

  const { error } = await supabase.from("ticket_message").insert({
    ticket_id: ticketId,
    author_kind: "user",
    author_id: user?.id || null,
    author_email: user?.email || null,
    author_name: authorName,
    kind: "message",
    body,
    is_internal: false,
  });
  if (error) throw error;
}
