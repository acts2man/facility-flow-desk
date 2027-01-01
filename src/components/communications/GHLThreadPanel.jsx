import { formatEmailDateTime } from "@/lib/emailTimes";
import RelatedEmails from "@/components/communications/RelatedEmails";
import React, { useState, useRef, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth, useReadOnlyMode } from "@/lib/AuthContext";
import { READ_ONLY_MESSAGE } from "@/components/ReadOnlyTooltip";
import {
  Send, Loader2, MessageSquare, Trash2,
  Star, Phone, SquarePen, MoreHorizontal,
  FileText, Image as ImageIcon, FileSpreadsheet, File as FileIcon, Download, AlertTriangle,
  ChevronDown, Paperclip, Building2,
} from "lucide-react";
import { DEPARTMENT_COLORS, pickDepartmentColorForString, getDepartmentLabel, deptRingShadow } from "@/lib/departmentColors";
import { useLlcSenders, findLlcSender, isWorkforceThread } from "@/lib/llcSenders";
import { getInternalCounterpartName, getMessageSenderName } from "@/lib/internalChat";
import { resolveThreadContactName } from "@/lib/contactResolution";
import {
  chatMeta, chatSeenBy, chatAttachments, chatEdit, chatDelete, chatAttachFile,
  parseChatNotes, mentionQuery, mentionMatches, applyMention, seenByLine,
  CHAT_META_KEY, CHAT_FILES_KEY, CHAT_SEEN_KEY,
  enterSends,
} from "@/lib/chatV1";
import { ChatFiles, ChatOwnActions, PendingFiles, MentionList, ChatGroupDialog, GroupButton, ChatSearchBox } from "@/components/communications/chat/ChatExtras";
import { stripThemeForegroundColor } from "@/lib/emailHtmlColors";
import { openEmailLinksInNewTab } from "@/lib/emailLinks";
import { isProtectedConversation } from "@/lib/secureEmail";
import { ProtectedBadge } from "./ProtectedEmailToggle";

// Signature accent shared across the comms workspace (Pass 1 / Pass 2).
const GOLD = "#d4a23b";

// All users are in Pacific; the raw timestamps are UTC.
const PACIFIC_TZ = "America/Los_Angeles";

// Parse a message timestamp into a Date, or null if missing/unparseable.
//
// public.communication_message stores created_at / updated_at as timestamptz.
// Depending on transport the value can arrive as ISO-8601 with a "Z" or a
// "+00:00"/"-07:00" offset, OR as Postgres' space-separated form with a bare
// numeric offset (e.g. "2026-07-22 09:30:43.371-07"). The previous normalizer
// blindly appended "Z" whenever the string lacked a "+", which turned any
// negative-offset value into "...-07Z" — an invalid date that rendered as
// "Invalid Date". We normalize defensively and NEVER return an Invalid Date:
// callers treat null as "no timestamp" and render nothing.
function parseTimestamp(value) {
  if (value == null) return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  let s = String(value).trim();
  if (!s) return null;
  // Postgres space separator → ISO "T" (only the date/time separator).
  s = s.replace(" ", "T");
  // Pad a bare-hour offset ("…-07") to a full offset ("…-07:00") so Date can
  // parse it — V8 rejects hour-only offsets. Guarded to strings with a time
  // component so a date-only value is never mangled.
  if (s.includes("T")) s = s.replace(/([+-]\d{2})$/, "$1:00");
  // Append "Z" (assume UTC) only when there is no timezone designator at all.
  // Matches: trailing Z, or ±HHMM / ±HH:MM.
  const hasTz = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
  if (!hasTz) s = `${s}Z`;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

// The canonical timestamp for a message: created_at is the authoritative
// column; created_date is the adapter's alias of it; updated_at is a last
// resort. Reading created_at first keeps us off the alias.
function msgTimestamp(msg) {
  return msg?.created_at ?? msg?.created_date ?? msg?.updated_at ?? msg?.updated_date ?? null;
}

function formatMsgTime(dateStr) {
  const d = parseTimestamp(dateStr);
  if (!d) return "";
  return d.toLocaleTimeString("en-US", { timeZone: PACIFIC_TZ, hour: "numeric", minute: "2-digit", hour12: true });
}

function DateDivider({ dateStr }) {
  const d = parseTimestamp(dateStr);
  // Render nothing rather than a broken "Invalid Date" separator.
  if (!d) return null;
  const tz = PACIFIC_TZ;
  const today = new Date().toLocaleDateString("en-US", { timeZone: tz });
  const yest = new Date(Date.now() - 86400000).toLocaleDateString("en-US", { timeZone: tz });
  const msgDay = d.toLocaleDateString("en-US", { timeZone: tz });
  const label = msgDay === today
    ? "TODAY"
    : msgDay === yest
      ? "YESTERDAY"
      : d.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric" }).toUpperCase();
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", margin: "1.25rem 0 0.75rem" }}>
      <span style={{
        fontSize: "0.625rem", color: "hsl(var(--muted-foreground))",
        fontWeight: "600", textTransform: "uppercase", letterSpacing: "0.05em",
      }}>
        {label}
      </span>
    </div>
  );
}

function avatarColorFor(name = "") {
  return pickDepartmentColorForString(name);
}

function getInitials(name) {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name[0]?.toUpperCase() || "?";
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function attachmentIcon(contentType) {
  const ct = (contentType || "").toLowerCase();
  if (ct.startsWith("image/")) return ImageIcon;
  if (ct === "application/pdf") return FileText;
  if (ct.includes("spreadsheet") || ct === "text/csv" || ct === "application/vnd.ms-excel") return FileSpreadsheet;
  if (ct.startsWith("text/")) return FileText;
  return FileIcon;
}

// File-type → scoped comms accent var for the chip tile tint (mode-adaptive).
function attachmentTintVar(contentType) {
  const ct = (contentType || "").toLowerCase();
  if (ct === "application/pdf") return "--comms-dept-rose";
  if (ct.startsWith("image/")) return "--comms-dept-violet";
  if (ct.includes("spreadsheet") || ct === "text/csv" || ct === "application/vnd.ms-excel") return "--comms-dept-emerald";
  if (ct.startsWith("text/")) return "--comms-dept-cyan";
  return null;
}

// Renders the attachment cards attached to a single CommunicationMessage.
// Calls getCommunicationAttachmentUrl on click to mint a fresh 1-hour signed
// URL — we never embed long-lived URLs in the page, and the stale
// storage_url on the row is treated as a hint only (and ignored on click).
//
// expectedCount comes from the parent message's `attachment_count`, set by
// processInboundEmail BEFORE attachments are persisted. When a new message
// arrives via real-time, this component first renders with no rows in cache;
// we poll every 2 s until we've loaded every expected attachment (or 60 s
// of polling has passed, at which point the upload almost certainly failed
// and additional polling won't help). Without this polling the user had to
// refresh the page to see attachments because the empty initial result was
// cached as fresh for 60 s.
function AttachmentList({ messageId, expectedCount = 0, isMine }) {
  const pollStartRef = useRef(Date.now());
  const { data: attachments = [], isLoading } = useQuery({
    queryKey: ["communication-attachments", messageId],
    queryFn: () =>
      base44.entities.CommunicationAttachment.filter({ message_id: messageId }).catch(() => []),
    enabled: !!messageId,
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: (query) => {
      const rows = query?.state?.data || [];
      // No expected attachments → no polling needed.
      if (!expectedCount || expectedCount <= 0) return false;
      // We've loaded everything the message advertised → stop.
      if (rows.length >= expectedCount) return false;
      // Bound the poll so a permanently-failed upload doesn't poll forever.
      if (Date.now() - pollStartRef.current > 60_000) return false;
      return 2000;
    },
  });

  if (isLoading || attachments.length === 0) return null;

  async function openAttachment(att) {
    console.log("[AttachmentList] click for attachment", att.id, att.filename);
    try {
      console.log("[AttachmentList] calling getCommunicationAttachmentUrl");
      const resp = await base44.functions.invoke("getCommunicationAttachmentUrl", {
        attachment_id: att.id,
      });
      console.log("[AttachmentList] raw response:", resp);
      const url = resp?.data?.signed_url ?? resp?.signed_url;
      console.log("[AttachmentList] extracted URL:", url);
      if (!url) {
        console.error("[AttachmentList] no signed_url returned:", resp);
        return;
      }

      // Fetch the file as a blob, then trigger a download from a same-origin
      // blob: URL. Why: cross-origin URLs (Supabase signed URLs are
      // cross-origin) ignore the <a download> attribute and just navigate
      // the new tab to the file. Buffering through a blob: URL turns the
      // download into a same-origin transfer where `download` is honored,
      // so the user gets a Save-As / direct download instead of a preview
      // tab.
      //
      // Tradeoffs we accept:
      //  - The whole file briefly lives in browser memory. Fine for our
      //    25MB per-attachment cap.
      //  - Images / PDFs that the user might have wanted to preview now
      //    download instead. The product decision is "always download";
      //    add a separate preview action later if preview becomes a
      //    real need.
      console.log("[AttachmentList] fetching file content");
      const fileResp = await fetch(url);
      if (!fileResp.ok) {
        console.error("[AttachmentList] fetch failed:", fileResp.status, fileResp.statusText);
        return;
      }
      const blob = await fileResp.blob();
      const blobUrl = URL.createObjectURL(blob);

      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = att.filename || "download";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      // Defer revocation past the synchronous click so the browser has
      // a chance to start the transfer. 1 s is the usual safe minimum.
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);

      console.log("[AttachmentList] download triggered for", att.filename);
    } catch (err) {
      console.error("[AttachmentList] download failed:", err);
    }
  }

  return (
    <div className={`flex flex-wrap gap-2 mt-2 w-full ${isMine ? "justify-end" : "justify-start"}`}>
      {attachments.map((att) => {
        const isAvailable = att.download_status === "downloaded";
        const Icon = attachmentIcon(att.content_type);
        const skippedReason = !isAvailable ? (att.download_error || att.download_status) : null;
        const tintVar = isAvailable ? attachmentTintVar(att.content_type) : null;
        return (
          <button
            key={att.id}
            type="button"
            disabled={!isAvailable}
            onClick={() => isAvailable && openAttachment(att)}
            title={isAvailable ? `${att.filename} — click to download` : `Unavailable: ${skippedReason}`}
            className={`group/att inline-flex items-center gap-2.5 max-w-full text-left
              pl-2 pr-2.5 py-1.5 rounded-lg border border-border bg-card
              transition-colors duration-150 motion-reduce:transition-none
              ${isAvailable ? "cursor-pointer hover:bg-accent hover:border-border" : "cursor-not-allowed bg-muted/40"}`}
          >
            <span
              className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0
                ${isAvailable && !tintVar ? "bg-muted/70 text-foreground/70" : ""}
                ${!isAvailable ? "bg-muted/50 text-muted-foreground" : ""}`}
              style={isAvailable && tintVar ? {
                background: `color-mix(in srgb, var(${tintVar}) 16%, transparent)`,
                color: `var(${tintVar})`,
              } : undefined}
            >
              {isAvailable
                ? <Icon className="w-4 h-4" />
                : <AlertTriangle className="w-4 h-4" />}
            </span>
            <span className="flex flex-col min-w-0">
              <span className="text-xs font-semibold text-foreground truncate max-w-[12rem]">
                {att.filename}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {isAvailable ? formatBytes(att.size) : `unavailable · ${skippedReason}`}
              </span>
            </span>
            {isAvailable && (
              <Download className="w-3.5 h-3.5 shrink-0 text-muted-foreground/50 group-hover/att:text-muted-foreground transition-colors duration-150 motion-reduce:transition-none" />
            )}
          </button>
        );
      })}
    </div>
  );
}

// Plain-text snippet for the collapsed-card preview line. Strips HTML and
// collapses whitespace; never returns more than ~140 chars. Kept defensive
// because body_html can be anything an inbound email server gave us.
function bodySnippet(msg, maxLen = 140) {
  const text = msg.body_text
    || (msg.body_html ? msg.body_html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ") : "");
  const collapsed = (text || "").replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > maxLen ? collapsed.slice(0, maxLen - 1).trim() + "…" : collapsed;
}

function formatLongTime(dateStr) {
  const d = parseTimestamp(dateStr);
  if (!d) return "";
  return d.toLocaleString("en-US", { timeZone: PACIFIC_TZ, dateStyle: "medium", timeStyle: "short" });
}

/**
 * EmailMessageCard
 *
 * Outlook-style collapsible card used for non-internal (email / SMS) thread
 * messages. Full-width, stacked chronologically — NO chat bubbles, NO
 * left/right alternating.
 *
 * Collapse strategy uses the CSS grid `0fr → 1fr` trick so the expand
 * animation works for variable body heights without measuring. Each card
 * owns its own `expanded` state; `defaultExpanded` seeds it on mount, which
 * is how "newest expanded, older collapsed" is implemented (caller passes
 * `defaultExpanded={isLast}`).
 *
 * Reuses (zero changes):
 *   - AttachmentList — same attachment query + signed-URL flow
 *   - bodySnippet / msg.body_html / msg.body_text — the same sanitized body
 *     produced upstream; we render whatever comes through
 *   - getInitials / avatarColorFor — same avatar treatment as the bubble
 *   - contactName resolution (passed in by the parent, which uses
 *     resolveThreadContactName)
 */
function EmailMessageCard({ msg, thread, contactName, isAdmin, onDelete, viewer, defaultExpanded }) {
  const [expanded, setExpanded] = useState(!!defaultExpanded);
  const isInbound = msg.direction === "inbound";
  const hasRichBody = !!(msg.body_html && msg.body_html.trim());
  const body = msg.body_text || (hasRichBody ? "" : "") || "";
  const msgTs = msgTimestamp(msg);
  const timeShort = formatEmailDateTime(msgTs);
  const timeLong = formatLongTime(msgTs);

  // Sender identity. Inbound prefers the resolved contactName. Outbound is
  // labelled with whoever the message was actually SENT AS — from_name (e.g.
  // the LLC/department display name), then from_email, and only the current
  // user as a last resort. This keeps an internal staff name from appearing on
  // an LLC/workforce (or department) send, which is sent by the entity, not a
  // person.
  const myEmail = (viewer?.email || "").toLowerCase();
  const senderEmail = (msg.from_email || "").toLowerCase();
  const isLlcThread = isWorkforceThread(thread);
  let isMine, senderDisplay;
  if (isInbound) {
    isMine = false;
    senderDisplay = contactName || msg.from_name || msg.from_email || "Contact";
  } else {
    // Outbound. "Mine" (the You badge + gold accent) means the viewer
    // personally sent it: a sender-email match, or a plain outbound in a
    // normal inbox. LLC/workforce threads are sent BY the LLC, not by the
    // viewer, so they are never "mine".
    const emailMatch = !!myEmail && (senderEmail === myEmail || senderEmail === (viewer?.inbox_email || "").toLowerCase());
    isMine = emailMatch || (!isLlcThread && msg.direction === "outbound");
    const viewerFullName = viewer ? `${viewer.first_name || ""} ${viewer.last_name || ""}`.trim() : "";
    // Show who actually sent it: from_name, then from_email, and only then
    // the current user's name. In workforce threads from_name is the LLC
    // display name (e.g. "Abundant Peace") — never an internal staff name.
    senderDisplay = msg.from_name || msg.from_email || viewerFullName || "Staff";
  }

  const snippet = bodySnippet(msg);
  const hasAttachments = msg.attachment_count > 0;

  // Recipient summary line ("to: foo@bar"). Defensive: to_email is a comma
  // string in some inbound messages, a single string in others.
  const recipientLine = useMemo(() => {
    if (!msg.to_email) return null;
    const list = String(msg.to_email).split(/[,;]/).map(s => s.trim()).filter(Boolean);
    if (list.length === 0) return null;
    if (list.length === 1) return list[0];
    return `${list[0]} +${list.length - 1}`;
  }, [msg.to_email]);

  function onHeaderKey(e) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setExpanded(v => !v);
    }
  }

  return (
    <div
      role="article"
      className="relative bg-card rounded-xl mb-2.5 overflow-hidden border
        transition-[border-color,box-shadow] duration-150 motion-reduce:transition-none"
      style={{
        borderColor: "var(--comms-hairline)",
        // Soft elevation (dialed down via the var's negative spread) only when
        // expanded so the active message reads as a real, lifted mail card.
        boxShadow: expanded ? "var(--comms-elev)" : undefined,
      }}
    >
      {/* Signature notch: gold (with glow) marks the viewer's own outbound messages. */}
      <span
        aria-hidden
        className="absolute left-0 top-0 bottom-0 w-[3px] rounded-r-full"
        style={{ background: isMine ? GOLD : "transparent", boxShadow: isMine ? "var(--comms-glow-gold)" : undefined }}
      />
      {/* Header — always visible. Whole row is the toggle button. */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}
        onKeyDown={onHeaderKey}
        className={`flex items-center gap-2.5 px-3.5 py-2.5 cursor-pointer outline-none
          transition-colors duration-150 motion-reduce:transition-none
          ${expanded ? "" : "hover:bg-muted/35"}`}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-1.5 text-[13px]">
            <span className="font-semibold text-foreground truncate">
              {senderDisplay}
            </span>
            {isMine && (
              <span
                className="shrink-0 text-[10px] font-bold uppercase tracking-[0.04em] px-1.5 rounded-full"
                style={{ color: "#a37f25", background: "rgba(212,162,59,0.15)" }}
              >
                You
              </span>
            )}
            {expanded && msg.from_email && (
              <span className="text-[11px] text-muted-foreground truncate">
                &lt;{msg.from_email}&gt;
              </span>
            )}
          </div>

          {!expanded && snippet && (
            <p className="mt-0.5 mb-0 text-xs leading-snug text-muted-foreground truncate">
              {snippet}
            </p>
          )}

          {expanded && recipientLine && (
            <p className="mt-0.5 mb-0 text-[11px] text-muted-foreground truncate">
              to: {recipientLine}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isProtectedConversation([msg]) && <ProtectedBadge />}
          {hasAttachments && (
            <Paperclip aria-label="Has attachments" className="w-3.5 h-3.5 text-muted-foreground" />
          )}
          <span title={timeLong} className="text-[11px] text-muted-foreground whitespace-nowrap tabular-nums">
            {expanded ? timeLong : timeShort}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none"
            style={{ transform: expanded ? "rotate(180deg)" : "rotate(0deg)" }}
          />
        </div>
      </div>

      {/* Collapsible body. Grid 0fr→1fr trick gives a smooth height
          transition without needing to measure the content. */}
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: expanded ? "1fr" : "0fr" }}
      >
        <div className="overflow-hidden">
          <div className="border-t border-border/60 px-4 pt-3.5 pb-4 bg-background text-foreground break-words">
            {msg.subject && (
              <p className="mt-0 mb-2.5 text-[13px] font-bold text-foreground">
                {msg.subject}
              </p>
            )}
            {hasRichBody ? (
              // Light "email canvas": sender HTML is authored for a white
              // background, so we render it on a FIXED white / dark-text island
              // regardless of the (dark-by-default) comms theme. Without this,
              // the sender's own dark inline colors land on the dark reading
              // pane and read as black-on-black (visible only when highlighted).
              // Fixed hex values — NOT theme variables — keep the island light
              // even in dark mode; uncolored text inherits #1a1a1a (dark-on-white)
              // instead of the pane's light-on-dark. The surrounding card chrome
              // (sender, timestamp, collapse control, subject) stays on the app
              // theme — only the rendered email body becomes the light island.
              // This is the Gmail/Outlook-web approach. Internal chat bubbles use
              // MessageBubble and are unaffected.
              <div
                className="email-html-body max-w-[68ch] text-sm leading-relaxed rounded-lg overflow-x-auto
                  [&_p]:my-2 [&_a]:underline [&_a]:text-[#0b57d0] [&_img]:max-w-full [&_img]:h-auto [&_img]:rounded
                  [&_blockquote]:border-l-4 [&_blockquote]:border-[#dadce0] [&_blockquote]:pl-3 [&_blockquote]:text-[#5f6368]
                  [&_table]:max-w-full [&_th]:text-[#1a1a1a] [&_td]:text-[#1a1a1a]
                  [&_h1]:text-[#1a1a1a] [&_h2]:text-[#1a1a1a] [&_h3]:text-[#1a1a1a] [&_li]:text-[#1a1a1a]"
                style={{ background: "#ffffff", color: "#1a1a1a", padding: "0.85rem 1rem" }}
                dangerouslySetInnerHTML={{ __html: openEmailLinksInNewTab(stripThemeForegroundColor(msg.body_html)) }}
              />
            ) : body ? (
              <div className="max-w-[68ch] text-sm leading-relaxed whitespace-pre-wrap">{body}</div>
            ) : (
              <p className="m-0 text-muted-foreground italic">(no message body)</p>
            )}

            {(msg.attachment_count > 0 || msg.attachment_count == null) && (
              <AttachmentList
                messageId={msg.id}
                expectedCount={msg.attachment_count || 0}
                isMine={false}
              />
            )}

            {isAdmin && (
              <div className="mt-2.5 flex justify-end">
                <button
                  onClick={(e) => { e.stopPropagation(); onDelete(msg.id); }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border
                    text-[11px] text-muted-foreground hover:text-destructive hover:border-destructive/40
                    transition-colors duration-150 motion-reduce:transition-none"
                >
                  <Trash2 className="w-3 h-3" /> Delete
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// Internal-chat bubble. Cleaned-up version of the original MessageBubble:
// theme-aware colors instead of hardcoded #111 / #fff, consistent radius,
// tighter spacing. Email threads no longer use this — see EmailMessageCard.
function MessageBubble({ msg, thread, contactName, isAdmin, onDelete, viewer, chat }) {
  const isInternal = msg.direction === "internal";
  const isInbound = msg.direction === "inbound";
  const hasRichBody = !!(msg.body_html && msg.body_html.trim());
  const chatDeleted = !!(chat && chat.meta?.deleted_at);
  const chatEdited = !!(chat && chat.meta?.edited_body && !chatDeleted);
  const body = chatDeleted
    ? "This message was deleted."
    : (chatEdited ? chat.meta.edited_body : (msg.body_text || (hasRichBody ? msg.body_html.replace(/<[^>]+>/g, " ").trim() : "") || "(No content)"));
  const timeLabel = formatMsgTime(msgTimestamp(msg));

  // "isMine" is determined by comparing the MESSAGE's sender email to the
  // viewer's email — never by anything on the thread (assigned_to, subject,
  // participant order). Casing normalized because Base44 sometimes stores
  // emails with different casing on read vs write.
  const myEmail = (viewer?.email || "").toLowerCase();
  const senderEmail = (msg.from_email || "").toLowerCase();
  let isMine, senderDisplay;
  if (isInternal) {
    isMine = !!myEmail && senderEmail === myEmail;
    senderDisplay = getMessageSenderName(msg, thread, viewer);
  } else if (isInbound) {
    isMine = false;
    senderDisplay = contactName || msg.from_name || msg.from_email || "Contact";
  } else {
    isMine = true;
    const viewerFullName = viewer ? `${viewer.first_name || ""} ${viewer.last_name || ""}`.trim() : "";
    // Outbound: prefer the actual sender (from_name -> from_email), falling
    // back to the current user's name only when both are empty.
    senderDisplay = msg.from_name || msg.from_email || viewerFullName || "Staff";
  }

  const avatar = avatarColorFor(senderDisplay);
  const initials = getInitials(senderDisplay);

  // Theme-aware bubble colors. The previous implementation used hardcoded
  // #111 / #fff which broke in dark mode.
  const bubbleBg = isMine
    ? "hsl(var(--foreground))"
    : "hsl(var(--muted)/0.6)";
  const bubbleFg = isMine
    ? "hsl(var(--background))"
    : "hsl(var(--foreground))";
  const bubbleBorder = isMine ? "transparent" : "hsl(var(--border))";

  return (
    <div className="group" style={{
      display: "flex", flexDirection: isMine ? "row-reverse" : "row",
      alignItems: "flex-end", gap: "0.5rem", marginBottom: "0.625rem",
    }}>
      <div style={{
        width: "1.625rem", height: "1.625rem", borderRadius: "9999px",
        background: avatar.bg, color: avatar.text,
        display: "flex", alignItems: "center", justifyContent: "center",
        fontSize: "0.625rem", fontWeight: "700", flexShrink: 0,
      }}>
        {initials}
      </div>
      <div style={{ maxWidth: "72%", display: "flex", flexDirection: "column", alignItems: isMine ? "flex-end" : "flex-start" }}>
        <div style={{
          display: "flex", alignItems: "center", gap: "0.4rem",
          fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))",
          marginBottom: "0.2rem",
          padding: "0 0.2rem",
        }}>
          <span style={{ fontWeight: "600", color: "hsl(var(--foreground))" }}>{senderDisplay}</span>
          <span>·</span>
          <span>{timeLabel}</span>
        </div>
        <div style={{
          background: bubbleBg,
          color: bubbleFg,
          border: `1px solid ${bubbleBorder}`,
          borderRadius: "1rem",
          padding: "0.55rem 0.85rem",
          fontSize: "0.875rem", lineHeight: "1.45",
          whiteSpace: hasRichBody ? "normal" : "pre-wrap",
          wordBreak: "break-word",
        }}>
          {hasRichBody && !chatDeleted && !chatEdited
            ? <div dangerouslySetInnerHTML={{ __html: openEmailLinksInNewTab(stripThemeForegroundColor(msg.body_html)) }} />
            : <span style={chatDeleted ? { fontStyle: "italic", opacity: 0.7 } : undefined}>{body}</span>}
          {chatEdited && <span style={{ fontSize: "0.6875rem", opacity: 0.7 }}> (edited)</span>}
          {chat && !chatDeleted && <ChatFiles files={chat.files} />}
        </div>
        {chat && isMine && !chatDeleted && <ChatOwnActions onEdit={() => chat.onEdit(msg, body)} onDelete={() => chat.onDelete(msg)} />}
        {!chat && (msg.attachment_count > 0 || msg.attachment_count == null) && (
          <AttachmentList
            messageId={msg.id}
            expectedCount={msg.attachment_count || 0}
            isMine={isMine}
          />
        )}
        {isAdmin && (
          <button
            onClick={() => onDelete(msg.id)}
            className="opacity-0 group-hover:opacity-100"
            style={{
              marginTop: "0.25rem",
              background: "none", border: "none", cursor: "pointer",
              color: "hsl(var(--muted-foreground))", padding: 0,
              transition: "opacity 0.15s", fontSize: "0.6875rem",
              display: "flex", alignItems: "center", gap: "0.25rem",
            }}
          >
            <Trash2 style={{ width: "0.75rem", height: "0.75rem" }} />
          </button>
        )}
      </div>
    </div>
  );
}

// Composer-specific helpers (FromSelect, ToolbarButton, ActionIconButton,
// ChannelToggle) moved to ./composer/ThreadComposer.jsx when the docked
// composer became a pop-out window.

export default function GHLThreadPanel({ thread, isInternal, isSupervisor, onThreadUpdated, onComposeNew, allThreads, onOpenThread }) {
  const { user } = useAuth();
  const isReadOnly = useReadOnlyMode();
  const isAdmin = user?.role === "admin" || isSupervisor;
  const qc = useQueryClient();
  const scrollRef = useRef(null);
  const [moreOpen, setMoreOpen] = useState(false);

  // `body` / `setBody` are kept for the internal-chat docked textarea below.
  // The email composer (with all its state — channel, bodyHtml, subject,
  // toEmail, fromEmail, cc, bcc, attachments, refs, mutations) was extracted
  // to ./composer/ThreadComposer.jsx and is rendered as a pop-out window
  // from Communications.jsx.
  const [body, setBody] = useState("");

  const { data: linkedContact } = useQuery({
    queryKey: ["comm-contact", thread?.contact_id],
    queryFn: () => base44.entities.CommunicationContact.filter({ id: thread.contact_id }),
    enabled: !!thread?.contact_id,
    select: res => res[0] || null,
  });

  // Directories for the contact name resolver — never fall back to thread.subject.
  const { data: dirUsers = [] } = useQuery({
    queryKey: ["resolution-users"],
    queryFn: async () => {
      const r = await base44.functions.invoke("listInternalChatUsers", {});
      return r?.data?.users || [];
    },
    staleTime: 5 * 60 * 1000,
  });
  const { data: dirCommContacts = [] } = useQuery({
    queryKey: ["resolution-comm-contacts"],
    queryFn: () => base44.entities.CommunicationContact.list("-last_activity_at", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const { data: dirResidentContacts = [] } = useQuery({
    queryKey: ["resolution-resident-contacts"],
    queryFn: () => base44.entities.ResidentContact.list("-created_date", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const { data: dirBillingContacts = [] } = useQuery({
    queryKey: ["resolution-billing-contacts"],
    queryFn: () => base44.entities.BillingContact.list("-created_date", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });

  const { data: messages = [], isLoading: loadingMsgs } = useQuery({
    queryKey: ["thread-messages", thread?.id],
    queryFn: () => base44.entities.CommunicationMessage.filter({ thread_id: thread.id }, "created_date", 500),
    enabled: !!thread?.id,
    refetchInterval: 15000,
  });

  // Header still needs the user's display name (for internal-chat composer line)
  // and the department color, but the From/To/subject/channel composer state
  // was removed along with the docked composer.
  const userDisplayName = `${user?.first_name || ""} ${user?.last_name || ""}`.trim() || user?.email || "Sacramento Senior Care";

  useEffect(() => {
    setBody("");
  }, [thread?.id]);

  useEffect(() => {
    if (scrollRef.current) {
      setTimeout(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, 50);
    }
  }, [messages.length, thread?.id]);

  const deleteMsgMutation = useMutation({
    mutationFn: id => base44.entities.CommunicationMessage.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["thread-messages", thread?.id] }),
  });

  const deleteThreadMutation = useMutation({
    mutationFn: async () => {
      const msgs = await base44.entities.CommunicationMessage.filter({ thread_id: thread.id }, "created_date", 500);
      await Promise.all(msgs.map(m => base44.entities.CommunicationMessage.delete(m.id)));
      await base44.entities.CommunicationThread.delete(thread.id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      if (onThreadUpdated) onThreadUpdated();
    },
  });

  const isInternalThread = isInternal || thread?.source_channel === "internal" || thread?.department_key === "internal" || thread?.inbox_type === "internal";

  // LLC "timesheet" thread → resolve the owning LLC's display_name so the
  // header makes it unambiguous which entity is replying. Only display_name is
  // ever shown — never the llc_id, never the legal entity name.
  const isLlcThread = isWorkforceThread(thread);
  const { data: llcSenders = [] } = useLlcSenders(isLlcThread);
  const llcSender = isLlcThread ? findLlcSender(llcSenders, thread?.department_inbox_id) : null;
  const llcHeaderLabel = llcSender?.display_name || "Timesheets";

  // ---- Internal Chat v1: files, @mentions, edit / delete, seen by, groups, search ----
  const [chatFiles, setChatFiles] = useState([]);
  const [groupOpen, setGroupOpen] = useState(false);
  const chatNotes = parseChatNotes(thread);
  const { data: chatPeopleRaw = [] } = useQuery({
    queryKey: ["dm-picker-users"],
    queryFn: async () => (await base44.functions.invoke("listInternalChatUsers", {}))?.data?.users || [],
    staleTime: 60000,
    enabled: !!thread?.id && isInternalThread,
  });
  const chatPeople = chatPeopleRaw
    .filter(u => chatNotes.ids.includes(u.id) && u.id !== user?.id)
    .map(u => ({ id: u.id, name: `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email }));
  const chatMatches = mentionMatches(mentionQuery(body), chatPeople);
  const { data: chatMetaRows = [] } = useQuery({
    queryKey: [CHAT_META_KEY, thread?.id],
    queryFn: () => chatMeta(thread.id),
    enabled: !!thread?.id && isInternalThread, refetchInterval: 15000, retry: false,
  });
  const { data: chatFileRows = [] } = useQuery({
    queryKey: [CHAT_FILES_KEY, thread?.id],
    queryFn: () => chatAttachments(thread.id),
    enabled: !!thread?.id && isInternalThread, refetchInterval: 15000, retry: false,
  });
  const { data: chatSeenRows = [] } = useQuery({
    queryKey: [CHAT_SEEN_KEY, thread?.id],
    queryFn: () => chatSeenBy(thread.id),
    enabled: !!thread?.id && isInternalThread, refetchInterval: 15000, retry: false,
  });
  const refreshChat = () => {
    qc.invalidateQueries({ queryKey: ["thread-messages", thread?.id] });
    qc.invalidateQueries({ queryKey: [CHAT_META_KEY, thread?.id] });
    qc.invalidateQueries({ queryKey: [CHAT_FILES_KEY, thread?.id] });
  };

  const sendInternalMutation = useMutation({
    mutationFn: async () => {
      if (!body.trim() && chatFiles.length === 0) throw new Error("Message is required");
      const created = await base44.entities.CommunicationMessage.create({
        thread_id: thread.id,
        channel: "internal",
        direction: "internal",
        from_email: user?.email || "",
        from_name: `${user?.first_name || ""} ${user?.last_name || ""}`.trim() || user?.email || "Unknown",
        body_text: body.trim() || "(file)",
        attachment_count: chatFiles.length,
      });
      for (const f of chatFiles) await chatAttachFile(thread.id, created.id, f);
      await base44.entities.CommunicationThread.update(thread.id, {
        last_message_at: new Date().toISOString(),
        status: "open",
      });
    },
    onSuccess: () => {
      setBody("");
      setChatFiles([]);
      refreshChat();
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-internal"] });
      if (onThreadUpdated) onThreadUpdated();
    },
    onError: (e) => window.alert(e?.message || "Could not send. Nothing was lost; try again."),
  });
  const chatEditOrDelete = {
    onEdit: async (msg, current) => {
      const next = window.prompt("Edit your message (the original is kept on record):", current);
      if (next == null || !next.trim() || next.trim() === current) return;
      try { await chatEdit(msg.id, next.trim()); refreshChat(); } catch (e) { window.alert(e?.message || "Could not edit."); }
    },
    onDelete: async (msg) => {
      if (!window.confirm("Delete this message? It will show as deleted; a record is kept.")) return;
      try { await chatDelete(msg.id); refreshChat(); } catch (e) { window.alert(e?.message || "Could not delete."); }
    },
  };

  if (!thread) {
    return (
      <div className="flex-1 h-full flex flex-col items-center justify-center gap-3 px-6 text-center bg-background">
        <div
          className="w-14 h-14 rounded-2xl bg-muted/60 flex items-center justify-center ring-1 ring-inset ring-border"
          style={{ boxShadow: "var(--comms-glow-gold)" }}
        >
          <MessageSquare className="w-6 h-6" style={{ color: "var(--comms-gold)" }} />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-semibold text-foreground">Select a conversation</p>
          <p className="text-[13px] text-muted-foreground max-w-[15rem]">
            Choose a thread from the list to read and reply.
          </p>
        </div>
      </div>
    );
  }

  const contactFullName = linkedContact
    ? `${linkedContact.first_name || ""} ${linkedContact.last_name || ""}`.trim()
    : null;
  const lastInbound = [...messages].reverse().find(m => m.direction === "inbound");
  const rawMsgName = lastInbound?.from_name || "";
  const msgNameIsEmail = !rawMsgName || rawMsgName.includes("@");

  // Use ID-based participant lookup, not name-string matching — handles
  // duplicate / similar names and missing user.first_name/last_name.
  const internalOtherName = isInternalThread ? getInternalCounterpartName(thread, user) : null;

  // Resolve via the directory chain so a User / ResidentContact /
  // BillingContact match wins over the email subject. NEVER use
  // thread.subject as a name — the subject is the email subject line.
  const candidateEmails = [
    lastInbound?.from_email,
    thread.contact_email,
    thread.to_email,
    linkedContact?.email,
  ].filter(Boolean);
  const resolvedName = !isInternalThread
    ? resolveThreadContactName(thread, {
        users: dirUsers,
        communicationContacts: dirCommContacts,
        residentContacts: dirResidentContacts,
        billingContacts: dirBillingContacts,
      }, {
        contactById: linkedContact ? { [linkedContact.id]: linkedContact } : {},
        candidateEmails,
      })
    : null;

  const headerName = isInternalThread
    ? internalOtherName
    : (contactFullName && contactFullName !== linkedContact?.email)
      ? contactFullName
      : (!msgNameIsEmail ? rawMsgName : null)
        || (resolvedName && resolvedName !== "Unknown" ? resolvedName : null)
        || candidateEmails[0]
        || "Unknown";

  const headerAvatar = thread.department_key && DEPARTMENT_COLORS[thread.department_key]
    ? DEPARTMENT_COLORS[thread.department_key]
    : avatarColorFor(headerName);
  // Personal inbox threads carry no department identity — suppress the
  // department dot/label in the header (Bug 2).
  const deptColor = (thread.department_key && thread.inbox_type !== "personal")
    ? DEPARTMENT_COLORS[thread.department_key]
    : null;

  // Build messages with date dividers. Email threads render each message as
  // an Outlook-style collapsible card (full width, stacked chronologically).
  // Internal-chat threads keep the polished bubble layout. The branch is
  // driven by the SAME isInternalThread check used everywhere else in this
  // file (source_channel / department_key / inbox_type === 'internal').
  const rendered = [];
  let lastDay = null;
  const lastMsgIndex = messages.length - 1;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const ts = msgTimestamp(msg);
    const parsed = parseTimestamp(ts);
    const day = parsed ? parsed.toLocaleDateString("en-US", { timeZone: PACIFIC_TZ }) : null;
    if (day && day !== lastDay) {
      rendered.push(<DateDivider key={`div-${day}-${i}`} dateStr={ts} />);
      lastDay = day;
    }
    // Fall back through the same chain the thread header uses so each
    // inbound message gets a stable name (contact full name → directory
    // resolution → null and let the renderer pick its own fallback).
    const inboundDisplayName = msg.direction === "inbound"
      ? (contactFullName || (resolvedName && resolvedName !== "Unknown" ? resolvedName : null))
      : null;
    if (isInternalThread) {
      rendered.push(
        <MessageBubble
          key={msg.id}
          msg={msg}
          thread={thread}
          contactName={inboundDisplayName}
          isAdmin={isAdmin}
          viewer={user}
          chat={{
            meta: chatMetaRows.find(r => String(r.message_id) === String(msg.id)),
            files: chatFileRows.filter(r => String(r.message_id) === String(msg.id)),
            ...chatEditOrDelete,
          }}
          onDelete={id => { if (window.confirm("Delete this message?")) deleteMsgMutation.mutate(id); }}
        />
      );
    } else {
      rendered.push(
        <EmailMessageCard
          key={msg.id}
          msg={msg}
          thread={thread}
          contactName={inboundDisplayName}
          isAdmin={isAdmin}
          viewer={user}
          defaultExpanded={i === lastMsgIndex}
          onDelete={id => { if (window.confirm("Delete this message?")) deleteMsgMutation.mutate(id); }}
        />
      );
    }
  }

  const channelLabel = thread.source_channel === "sms" ? "SMS" : (isInternalThread ? "Internal" : "Email");

  return (
    <div className="flex flex-col h-full overflow-hidden bg-background">
      {/* Ambient sheen — faint luminous edge at the very top of the reading pane */}
      <div aria-hidden className="h-px w-full shrink-0" style={{ background: "var(--comms-ambient)" }} />
      {/* Thread Header */}
      <div className="flex items-center gap-3 px-5 py-3 border-b border-border bg-card shrink-0">
        <div
          className="w-9 h-9 rounded-full flex items-center justify-center text-[13px] font-bold shrink-0"
          style={{
            background: headerAvatar.bg,
            color: headerAvatar.text,
            boxShadow: deptColor ? deptRingShadow(thread.department_key) : undefined,
          }}
        >
          {getInitials(headerName)}
        </div>
        <div className="flex-1 min-w-0">
          <h2 className="comms-display m-0 text-[15px] font-semibold tracking-tight text-foreground truncate">
            {headerName}
          </h2>
          <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-muted-foreground">
            {deptColor && (
              <span className="w-2 h-2 rounded-full shrink-0 ring-1 ring-inset ring-black/5" style={{ background: deptColor.bg }} />
            )}
            {isLlcThread && (
              <span
                className="inline-flex items-center gap-1 px-1.5 h-[1.05rem] rounded-full text-[10px] font-semibold shrink-0"
                style={{ color: "#a37f25", background: "rgba(212,162,59,0.15)" }}
                title={`Replies send as ${llcHeaderLabel}`}
              >
                <Building2 className="w-3 h-3" />
                {llcHeaderLabel}
              </span>
            )}
            <span className="capitalize">
              {isInternalThread
                ? "Direct Message"
                : (thread.inbox_type === "personal"
                    ? "Personal Inbox"
                    : isLlcThread
                      ? "Timesheets"
                      : getDepartmentLabel(thread.department_key))}
            </span>
            <span className="opacity-40">•</span>
            <span>{channelLabel}</span>
            {!isInternalThread && (
              <>
                <span className="opacity-40">•</span>
                <span className="capitalize">{thread.status}</span>
              </>
            )}
          </div>
        </div>

        {/* Right-side actions: star + ••• */}
        <div className="flex items-center gap-1.5 relative">
          {isInternalThread && <ChatSearchBox onOpenThread={onOpenThread} />}
          {isInternalThread && chatNotes.isGroup && <GroupButton onClick={() => setGroupOpen(true)} />}
          <button
            title="Star"
            className="w-7 h-7 rounded-md border border-border bg-transparent flex items-center justify-center
              text-muted-foreground hover:bg-muted/60 hover:text-foreground
              transition-colors duration-150 motion-reduce:transition-none"
          >
            <Star className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setMoreOpen(v => !v)}
            title="More"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            className="w-7 h-7 rounded-md border border-border bg-transparent flex items-center justify-center
              text-muted-foreground hover:bg-muted/60 hover:text-foreground
              transition-colors duration-150 motion-reduce:transition-none"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>
          {moreOpen && (
            <div
              role="menu"
              className="absolute right-0 top-[calc(100%+4px)] z-50 min-w-[180px] overflow-hidden
                rounded-lg border border-border bg-card shadow-lg"
            >
              {!isInternalThread && onComposeNew && (
                <button
                  role="menuitem"
                  onClick={() => { setMoreOpen(false); onComposeNew(); }}
                  className="flex items-center gap-2 w-full px-3 py-2 text-[13px] text-left text-foreground
                    hover:bg-muted/60 transition-colors duration-150 motion-reduce:transition-none"
                >
                  <SquarePen className="w-3.5 h-3.5" /> New Email
                </button>
              )}
              <button
                disabled
                className="flex items-center gap-2 w-full px-3 py-2 text-[13px] text-left text-muted-foreground/50 cursor-not-allowed"
              >
                <Phone className="w-3.5 h-3.5" /> Call (coming soon)
              </button>
              {isAdmin && (
                <button
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    if (window.confirm("Delete this entire conversation? This cannot be undone.")) deleteThreadMutation.mutate();
                  }}
                  className="flex items-center gap-2 w-full px-3 py-2 text-[13px] text-left text-destructive
                    hover:bg-destructive/10 transition-colors duration-150 motion-reduce:transition-none"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete Conversation
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {!isInternalThread && onOpenThread && (
        <RelatedEmails thread={thread} allThreads={allThreads} onOpenThread={onOpenThread} />
      )}

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-5 bg-muted/25">
        {loadingMsgs ? (
          <div className="flex justify-center py-10">
            <div className="w-5 h-5 rounded-full border-2 border-primary border-t-transparent animate-spin motion-reduce:animate-none" />
          </div>
        ) : messages.length === 0 ? (
          <p className="text-center text-muted-foreground text-sm pt-10">
            No messages in this thread yet
          </p>
        ) : rendered}
        {isInternalThread && (() => {
          const mine = [...messages].reverse().find(m => (m.from_email || "").toLowerCase() === (user?.email || "").toLowerCase());
          const line = mine ? seenByLine(chatSeenRows, msgTimestamp(mine)) : "";
          return line ? <div style={{ textAlign: "right", fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))" }}>{line}</div> : null;
        })()}
      </div>
      {isInternalThread && chatNotes.isGroup && (
        <ChatGroupDialog thread={thread} open={groupOpen} onClose={() => setGroupOpen(false)} onDone={onThreadUpdated} />
      )}

      {/* For NON-internal threads the docked composer is gone — the
          reading pane gets the full vertical space and Reply / Reply All /
          Forward open the pop-out compose window managed by
          Communications.jsx. The internal-chat textarea below remains the
          docked chat-style input since DMs are conversational, not email-
          shaped. */}
      {isInternalThread && (
        <div style={{
          borderTop: "1px solid hsl(var(--border))",
          background: "hsl(var(--background))",
          padding: "0.625rem 0.75rem 0.75rem",
          flexShrink: 0,
        }}>
          <div style={{ padding: "0.5rem 1rem 0.625rem" }}>
            <div style={{
              display: "flex", alignItems: "center", gap: "0.4rem",
              fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))",
              marginBottom: "0.4rem",
            }}>
              <span style={{ fontWeight: "600", color: "hsl(var(--foreground))" }}>{userDisplayName}</span>
              <span>→</span>
              <span>{headerName}</span>
            </div>
            <MentionList matches={chatMatches} onPick={m => setBody(applyMention(body, m.name))} />
            <PendingFiles files={chatFiles} onRemove={i => setChatFiles(chatFiles.filter((_, j) => j !== i))} />
            <textarea
              value={body}
              onChange={e => setBody(e.target.value)}
              placeholder="Send a message... (type @ to mention someone)"
              style={{
                width: "100%", minHeight: "50px", resize: "none",
                border: "1px solid hsl(var(--border))", borderRadius: "0.5rem",
                padding: "0.5rem 0.625rem", fontSize: "0.8125rem",
                background: "hsl(var(--muted)/0.3)", outline: "none",
                color: "hsl(var(--foreground))", boxSizing: "border-box",
              }}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey && enterSends()) {
                  e.preventDefault();
                  if ((body.trim() || chatFiles.length) && !isReadOnly) sendInternalMutation.mutate();
                }
              }}
            />
            <div style={{
              display: "flex", alignItems: "center", justifyContent: "space-between",
              marginTop: "0.4rem",
            }}>
              <span style={{ fontSize: "0.625rem", color: "hsl(var(--muted-foreground))", display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                <label title="Attach files or photos (25 MB each)" style={{ cursor: "pointer", display: "inline-flex" }}>
                  <Paperclip className="w-[0.9rem] h-[0.9rem]" />
                  <input type="file" multiple style={{ display: "none" }} onChange={e => { setChatFiles([...chatFiles, ...Array.from(e.target.files || [])].slice(0, 10)); e.target.value = ""; }} />
                </label>
                {enterSends() ? "Enter to send · Shift+Enter for new line" : "Enter starts a new line"}
              </span>
              <button
                onClick={() => { if (!isReadOnly) sendInternalMutation.mutate(); }}
                disabled={isReadOnly || (!body.trim() && chatFiles.length === 0) || sendInternalMutation.isPending}
                title={isReadOnly ? READ_ONLY_MESSAGE : undefined}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border-none
                  bg-foreground text-background text-xs font-semibold
                  transition-opacity duration-150 motion-reduce:transition-none
                  ${(isReadOnly || (!body.trim() && chatFiles.length === 0) || sendInternalMutation.isPending) ? "opacity-50 cursor-not-allowed" : "cursor-pointer hover:opacity-90"}`}
              >
                {sendInternalMutation.isPending
                  ? <Loader2 className="w-[0.8125rem] h-[0.8125rem] animate-spin motion-reduce:animate-none" />
                  : <Send className="w-[0.8125rem] h-[0.8125rem]" />}
                Send
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}