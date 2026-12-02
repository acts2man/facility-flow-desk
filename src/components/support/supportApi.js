// Help Desk data layer. All reads/writes go through the shared Supabase client
// singleton. RLS on these tables is authenticated_all, so ordinary
// authenticated inserts/selects work — no service role needed.
//
// The DB handles ticket_number, updated_at, and audit logging via triggers.
// The client ONLY inserts columns it owns; never set ticket_number here.
import { supabase } from "@/lib/supabaseClient";

// Fire-and-forget notification trigger. Invokes the already-deployed
// `send-support-notification` Edge Function, which loads the ticket
// server-side and emails via Resend (it has its own server-side on/off
// switch). This is ALWAYS best-effort: it never throws, never blocks the UI,
// and never surfaces errors to the user — the user-facing insert/update must
// succeed regardless of email outcome. Callers should NOT await this.
//   type: 'manager_new_ticket' | 'manager_escalation' | 'reporter_update'
//       | 'manager_reporter_reply'  (emails the ticket's admin when a reporter replies)
export async function notifySupport(type, ticketId) {
  try {
    await supabase.functions.invoke("send-support-notification", {
      body: { type, ticket_id: ticketId },
    });
  } catch (e) {
    console.warn("support notify failed", e);
  }
}

// Fire-and-forget AI triage. Invokes the already-deployed `ai-triage-ticket`
// Edge Function, which investigates the ticket read-only and writes
// support_ticket.ai_diagnosis (+ ai_handled + an internal AI note) server-side.
// It runs ~15-40s. This is best-effort: it never throws and never surfaces
// errors — the ticket create/update that precedes it must succeed regardless.
// The triage panel awaits this (to show a spinner) before refetching; the
// new-ticket auto-run must NOT await it.
export async function triggerAiTriage(ticketId) {
  try {
    await supabase.functions.invoke("ai-triage-ticket", {
      body: { ticket_id: ticketId },
    });
  } catch (e) {
    console.warn("ai triage invoke failed", e);
  }
}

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
// `intake` is the structured intake record from src/lib/ticketIntake.js. It is
// stored under the existing client-owned `page_context.intake` rather than in a
// column of its own: the AI Developer's assessment reads
// `support_ticket.description` (via ai_developer_thread_context_raw), and the
// rendered answers are already in there, so the structured copy is for later
// analysis and needs no schema change or deploy ordering.
export async function createTicket({ user, category, subject, description, priority, role, lastRoute, intake }) {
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
    page_context: { ...capturePageContext({ role, lastRoute }), ...(intake ? { intake } : {}) },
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

// Thread messages for a ticket, oldest first. By default only public
// (non-internal) messages are returned — that's what reporters see. Admin
// surfaces pass { includeInternal: true } to also pull staff-only notes.
export async function fetchTicketMessages(ticketId, { includeInternal = false } = {}) {
  let query = supabase
    .from("ticket_message")
    .select("*")
    .eq("ticket_id", ticketId);
  if (!includeInternal) {
    query = query.eq("is_internal", false);
  }
  const { data, error } = await query.order("created_at", { ascending: true });
  if (error) throw error;
  return data || [];
}

// ── Admin queue ────────────────────────────────────────────────────────────

// All tickets across all reporters. Priority (urgent → low) then most-recent
// activity. The priority ordering is a custom enum rank, so we sort it
// client-side after pulling ordered by updated_at.
const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };

export async function fetchAllTickets() {
  const { data, error } = await supabase
    .from("support_ticket")
    .select("*")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  const rows = data || [];
  return rows
    .map((t, i) => ({ t, i }))
    .sort((a, b) => {
      const pa = PRIORITY_RANK[a.t.priority] ?? 99;
      const pb = PRIORITY_RANK[b.t.priority] ?? 99;
      if (pa !== pb) return pa - pb;
      return a.i - b.i; // preserve updated_at-desc order within a priority
    })
    .map(({ t }) => t);
}

// Resolve display names for a set of user_profile ids (e.g. ticket assignees).
// Returns a map of id → { full_name, email }.
export async function fetchUserProfilesByIds(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (unique.length === 0) return {};
  const { data, error } = await supabase
    .from("user_profile")
    .select("id, first_name, last_name, email")
    .in("id", unique);
  if (error) throw error;
  const map = {};
  (data || []).forEach((row) => {
    const fullName =
      [row.first_name, row.last_name].filter(Boolean).join(" ").trim() || row.email || null;
    map[row.id] = { full_name: fullName, email: row.email };
  });
  return map;
}

// Update whitelisted ticket fields. Deliberately restricted to the fields the
// admin UI owns — status, priority, assigned_to, resolution_summary. The DB
// triggers own ticket lifecycle timestamps (resolved_at, closed_at,
// first_response_at) and the auto status_change thread entries, so we never
// write those here.
const UPDATABLE_FIELDS = new Set(["status", "priority", "assigned_to", "resolution_summary"]);

export async function updateTicketFields(ticketId, fields) {
  const patch = {};
  Object.entries(fields || {}).forEach(([k, v]) => {
    if (UPDATABLE_FIELDS.has(k)) patch[k] = v;
  });
  if (Object.keys(patch).length === 0) return;
  const { error } = await supabase
    .from("support_ticket")
    .update(patch)
    .eq("id", ticketId);
  if (error) throw error;
}

// Active admins/staff who can own a ticket. Filters user_profile to active rows
// that are admins by any of the app's admin markers (is_admin, or role in the
// admin roles). Returns [{ id, name }] sorted by name, where name prefers
// display_name and falls back to first+last, then email.
export async function fetchAssignableAdmins() {
  const { data, error } = await supabase
    .from("user_profile")
    .select("id, display_name, first_name, last_name, email, is_active, is_admin, role")
    .eq("is_active", true)
    .or("is_admin.eq.true,role.in.(admin,app_manager)");
  if (error) throw error;
  return (data || [])
    .map((r) => ({
      id: r.id,
      name:
        (r.display_name && r.display_name.trim()) ||
        [r.first_name, r.last_name].filter(Boolean).join(" ").trim() ||
        r.email ||
        "Unnamed admin",
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Assign (or unassign) a ticket. Reuses updateTicketFields so the field
// whitelist and the DB-side triggers (audit log, timestamps) stay intact.
// Pass null/undefined for userId to clear the assignee.
export async function assignTicket(ticketId, userId) {
  await updateTicketFields(ticketId, { assigned_to: userId ?? null });
}

// Post a staff message (reply to reporter) or an internal note. author_kind is
// always 'staff'; kind + is_internal flip based on the note type.
export async function postStaffMessage({ ticketId, user, body, isInternal = false }) {
  const authorName =
    user?.full_name ||
    [user?.first_name, user?.last_name].filter(Boolean).join(" ") ||
    user?.email ||
    null;

  const { data, error } = await supabase.from("ticket_message").insert({
    ticket_id: ticketId,
    author_kind: "staff",
    author_id: user?.id || null,
    author_email: user?.email || null,
    author_name: authorName,
    kind: isInternal ? "internal_note" : "message",
    body,
    is_internal: isInternal,
  }).select().single();
  if (error) throw error;
  return data;
}

// Post a user reply onto a ticket thread.
export async function postReply({ ticketId, user, body }) {
  const authorName =
    user?.full_name ||
    [user?.first_name, user?.last_name].filter(Boolean).join(" ") ||
    user?.email ||
    null;

  const { data, error } = await supabase.from("ticket_message").insert({
    ticket_id: ticketId,
    author_kind: "user",
    author_id: user?.id || null,
    author_email: user?.email || null,
    author_name: authorName,
    kind: "message",
    body,
    is_internal: false,
  }).select().single();
  if (error) throw error;
  return data;
}

// ── Attachments ──────────────────────────────────────────────────────────────
// Private "support-attachments" bucket (25MB/file). Files are read back via
// short-lived signed URLs; rows live in public.ticket_attachment.

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB — matches the bucket limit
const ATTACHMENT_BUCKET = "support-attachments";

function sanitizeAttachmentName(name) {
  return (name || "file").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "file";
}

// Upload one file to the support-attachments bucket and record a
// ticket_attachment row. Throws on failure (callers upload per-file and surface
// a non-blocking warning) but never leaves an orphaned row without an object.
export async function uploadTicketAttachment({ ticketId, messageId = null, file }) {
  try {
    if (!file) throw new Error("No file provided");
    if (file.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `"${file.name}" is ${(file.size / 1024 / 1024).toFixed(1)} MB — the limit is 25 MB.`,
      );
    }

    const { data: authData } = await supabase.auth.getUser();
    const uid = authData?.user?.id || null;
    const uemail = authData?.user?.email || null;

    const safeName = sanitizeAttachmentName(file.name);
    const storagePath = `${ticketId}/${crypto.randomUUID()}_${safeName}`;

    const { error: uploadError } = await supabase.storage
      .from(ATTACHMENT_BUCKET)
      .upload(storagePath, file, {
        contentType: file.type || "application/octet-stream",
        upsert: false,
      });
    if (uploadError) throw uploadError;

    const { data, error } = await supabase
      .from("ticket_attachment")
      .insert({
        ticket_id: ticketId,
        ticket_message_id: messageId,
        uploaded_by: uid,
        uploaded_by_email: uemail,
        file_name: file.name || safeName,
        storage_path: storagePath,
        content_type: file.type || null,
        size_bytes: file.size,
      })
      .select()
      .single();
    if (error) throw error;
    return data;
  } catch (e) {
    console.warn("uploadTicketAttachment failed", e);
    throw e;
  }
}

// All attachment rows for a ticket, oldest first. Returns [] on error.
export async function listTicketAttachments(ticketId) {
  try {
    const { data, error } = await supabase
      .from("ticket_attachment")
      .select("*")
      .eq("ticket_id", ticketId)
      .order("created_at", { ascending: true });
    if (error) throw error;
    return data || [];
  } catch (e) {
    console.warn("listTicketAttachments failed", e);
    return [];
  }
}

// Short-lived signed URL for a stored attachment. Returns null on error.
export async function getAttachmentUrl(storagePath) {
  try {
    if (!storagePath) return null;
    const { data, error } = await supabase.storage
      .from(ATTACHMENT_BUCKET)
      .createSignedUrl(storagePath, 3600);
    if (error) throw error;
    return data?.signedUrl || null;
  } catch (e) {
    console.warn("getAttachmentUrl failed", e);
    return null;
  }
}

// ── Archive / Delete (admin-only) ────────────────────────────────────────────

// Archive a ticket — reversible. Sets archived_at/archived_by. Admin-only in the
// UI; the queue/list views hide archived tickets by default.
export async function archiveTicket(ticketId) {
  const { data: authData } = await supabase.auth.getUser();
  const { error } = await supabase
    .from("support_ticket")
    .update({ archived_at: new Date().toISOString(), archived_by: authData?.user?.id || null })
    .eq("id", ticketId);
  if (error) throw error;
}

// Reverse an archive — clears both archive columns.
export async function unarchiveTicket(ticketId) {
  const { error } = await supabase
    .from("support_ticket")
    .update({ archived_at: null, archived_by: null })
    .eq("id", ticketId);
  if (error) throw error;
}

// Permanently delete a ticket (destructive; for test tickets). The
// delete_support_ticket RPC hard-deletes the ticket + its messages / attachments
// / seen rows and enforces admin server-side — but it does NOT remove the storage
// objects, so we delete those first. Storage cleanup is best-effort: a hiccup
// there shouldn't strand the (intended) row delete. Returns the ticket_number.
export async function deleteTicket(ticketId) {
  try {
    const { data: atts } = await supabase
      .from("ticket_attachment")
      .select("storage_path")
      .eq("ticket_id", ticketId);
    const paths = (atts || []).map((a) => a.storage_path).filter(Boolean);
    if (paths.length) {
      const { error: rmError } = await supabase.storage.from("support-attachments").remove(paths);
      if (rmError) console.warn("deleteTicket: storage cleanup reported an error (continuing)", rmError);
    }
  } catch (e) {
    console.warn("deleteTicket: attachment cleanup failed (continuing to RPC)", e);
  }

  const { data, error } = await supabase.rpc("delete_support_ticket", { p_ticket_id: ticketId });
  if (error) throw error;
  return data; // ticket_number
}
