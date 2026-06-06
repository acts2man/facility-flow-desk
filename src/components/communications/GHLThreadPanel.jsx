import React, { useState, useRef, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth, useReadOnlyMode } from "@/lib/AuthContext";
import { READ_ONLY_MESSAGE } from "@/components/ReadOnlyTooltip";
import {
  Send, Loader2, MessageSquare, Trash2,
  Star, Phone, SquarePen, MoreHorizontal,
  FileText, Image as ImageIcon, FileSpreadsheet, File as FileIcon, Download, AlertTriangle,
  ChevronDown, Paperclip,
} from "lucide-react";
import { DEPARTMENT_COLORS, pickDepartmentColorForString, getDepartmentLabel } from "@/lib/departmentColors";
import { getInternalCounterpartName, getMessageSenderName } from "@/lib/internalChat";
import { resolveThreadContactName } from "@/lib/contactResolution";

function formatMsgTime(dateStr) {
  if (!dateStr) return "";
  const normalizedStr = typeof dateStr === "string" && !dateStr.endsWith("Z") && !dateStr.includes("+") ? `${dateStr}Z` : dateStr;
  const d = new Date(normalizedStr);
  if (isNaN(d)) return "";
  const tz = "America/Los_Angeles";
  return d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true });
}

function DateDivider({ dateStr }) {
  const normalizedStr = typeof dateStr === "string" && !dateStr.endsWith("Z") && !dateStr.includes("+") ? `${dateStr}Z` : dateStr;
  const d = new Date(normalizedStr);
  const tz = "America/Los_Angeles";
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
    <div style={{
      display: "flex", flexDirection: "column", gap: "0.25rem",
      marginTop: "0.375rem",
      alignItems: isMine ? "flex-end" : "flex-start",
      width: "100%",
    }}>
      {attachments.map((att) => {
        const isAvailable = att.download_status === "downloaded";
        const Icon = attachmentIcon(att.content_type);
        const skippedReason = !isAvailable ? (att.download_error || att.download_status) : null;
        return (
          <button
            key={att.id}
            type="button"
            disabled={!isAvailable}
            onClick={() => isAvailable && openAttachment(att)}
            title={isAvailable ? `${att.filename} — click to download` : `Unavailable: ${skippedReason}`}
            style={{
              display: "flex", alignItems: "center", gap: "0.5rem",
              padding: "0.4rem 0.6rem",
              borderRadius: "0.5rem",
              border: "0.5px solid hsl(var(--border))",
              background: isAvailable ? "hsl(var(--background))" : "hsl(var(--muted)/0.4)",
              color: "hsl(var(--foreground))",
              fontSize: "0.75rem",
              cursor: isAvailable ? "pointer" : "not-allowed",
              maxWidth: "100%",
              textAlign: "left",
            }}
            onMouseEnter={(e) => { if (isAvailable) e.currentTarget.style.background = "hsl(var(--accent))"; }}
            onMouseLeave={(e) => { if (isAvailable) e.currentTarget.style.background = "hsl(var(--background))"; }}
          >
            {isAvailable
              ? <Icon style={{ width: "1rem", height: "1rem", flexShrink: 0, opacity: 0.7 }} />
              : <AlertTriangle style={{ width: "1rem", height: "1rem", flexShrink: 0, color: "hsl(var(--muted-foreground))" }} />}
            <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
              <span style={{
                fontWeight: "600",
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              }}>
                {att.filename}
              </span>
              <span style={{ fontSize: "0.6875rem", opacity: 0.7 }}>
                {isAvailable
                  ? formatBytes(att.size)
                  : `unavailable · ${skippedReason}`}
              </span>
            </div>
            {isAvailable && (
              <Download style={{ width: "0.875rem", height: "0.875rem", flexShrink: 0, opacity: 0.6 }} />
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
  if (!dateStr) return "";
  const normalized = typeof dateStr === "string" && !dateStr.endsWith("Z") && !dateStr.includes("+") ? `${dateStr}Z` : dateStr;
  const d = new Date(normalized);
  if (isNaN(d)) return "";
  const tz = "America/Los_Angeles";
  return d.toLocaleString("en-US", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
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
  const timeShort = formatMsgTime(msg.created_date || msg.updated_date);
  const timeLong = formatLongTime(msg.created_date || msg.updated_date);

  // Sender identity. Same precedence rules the bubble used — inbound prefers
  // the resolved contactName, outbound prefers the viewer's full name.
  const myEmail = (viewer?.email || "").toLowerCase();
  const senderEmail = (msg.from_email || "").toLowerCase();
  let isMine, senderDisplay;
  if (isInbound) {
    isMine = false;
    senderDisplay = contactName || msg.from_name || msg.from_email || "Contact";
  } else {
    isMine = !!myEmail && (senderEmail === myEmail || senderEmail === (viewer?.inbox_email || "").toLowerCase()) || msg.direction === "outbound";
    const viewerFullName = viewer ? `${viewer.first_name || ""} ${viewer.last_name || ""}`.trim() : "";
    const fromNameLooksReal = msg.from_name && !msg.from_name.includes("@") && !msg.from_name.includes("_");
    senderDisplay = (isMine && viewerFullName) || (fromNameLooksReal ? msg.from_name : null) || viewerFullName || "Staff";
  }

  const avatar = avatarColorFor(senderDisplay);
  const initials = getInitials(senderDisplay);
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
      style={{
        background: "hsl(var(--card))",
        border: expanded ? "1px solid hsl(var(--border))" : "1px solid hsl(var(--border)/0.6)",
        borderLeft: expanded ? `3px solid ${isMine ? "#d4a23b" : "hsl(var(--border))"}` : "1px solid hsl(var(--border)/0.6)",
        borderRadius: "0.625rem",
        marginBottom: "0.625rem",
        boxShadow: expanded ? "0 1px 3px hsl(var(--foreground)/0.05)" : "none",
        overflow: "hidden",
        transition: "border-color 150ms ease, box-shadow 150ms ease",
      }}
    >
      {/* Header — always visible. Whole row is the toggle button. */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}
        onKeyDown={onHeaderKey}
        style={{
          display: "flex", alignItems: "center", gap: "0.625rem",
          padding: "0.625rem 0.875rem",
          cursor: "pointer",
          outline: "none",
        }}
        onMouseEnter={e => { if (!expanded) e.currentTarget.style.background = "hsl(var(--muted)/0.35)"; }}
        onMouseLeave={e => { e.currentTarget.style.background = "transparent"; }}
      >
        <div style={{
          width: "2rem", height: "2rem", borderRadius: "9999px",
          background: avatar.bg, color: avatar.text,
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: "0.6875rem", fontWeight: "700", flexShrink: 0,
        }}>
          {initials}
        </div>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            display: "flex", alignItems: "baseline", gap: "0.4rem",
            fontSize: "0.8125rem",
          }}>
            <span style={{ fontWeight: "600", color: "hsl(var(--foreground))", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {senderDisplay}
            </span>
            {isMine && (
              <span style={{
                fontSize: "0.625rem", fontWeight: "700", letterSpacing: "0.04em",
                color: "#a37f25",
                background: "rgba(212,162,59,0.15)",
                padding: "0 0.35rem", borderRadius: "9999px",
                textTransform: "uppercase",
                flexShrink: 0,
              }}>
                You
              </span>
            )}
            {expanded && msg.from_email && (
              <span style={{ fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                &lt;{msg.from_email}&gt;
              </span>
            )}
          </div>

          {!expanded && snippet && (
            <p style={{
              margin: "0.15rem 0 0", fontSize: "0.75rem",
              color: "hsl(var(--muted-foreground))",
              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              lineHeight: 1.3,
            }}>
              {snippet}
            </p>
          )}

          {expanded && recipientLine && (
            <p style={{
              margin: "0.15rem 0 0", fontSize: "0.6875rem",
              color: "hsl(var(--muted-foreground))",
              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            }}>
              to: {recipientLine}
            </p>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", flexShrink: 0 }}>
          {hasAttachments && (
            <Paperclip
              aria-label="Has attachments"
              style={{ width: "0.875rem", height: "0.875rem", color: "hsl(var(--muted-foreground))" }}
            />
          )}
          <span title={timeLong} style={{
            fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))",
            whiteSpace: "nowrap",
          }}>
            {expanded ? timeLong : timeShort}
          </span>
          <ChevronDown
            aria-hidden="true"
            style={{
              width: "0.875rem", height: "0.875rem",
              color: "hsl(var(--muted-foreground))",
              transform: expanded ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 180ms ease",
            }}
          />
        </div>
      </div>

      {/* Collapsible body. Grid 0fr→1fr trick gives a smooth height
          transition without needing to measure the content. */}
      <div style={{
        display: "grid",
        gridTemplateRows: expanded ? "1fr" : "0fr",
        transition: "grid-template-rows 200ms ease",
      }}>
        <div style={{ overflow: "hidden" }}>
          <div style={{
            borderTop: "1px solid hsl(var(--border)/0.6)",
            padding: "0.875rem 1rem 1rem",
            background: "hsl(var(--background))",
            fontSize: "0.875rem", lineHeight: "1.55",
            color: "hsl(var(--foreground))",
            wordBreak: "break-word",
          }}>
            {msg.subject && (
              <p style={{ margin: "0 0 0.6rem", fontSize: "0.8125rem", fontWeight: "700", color: "hsl(var(--foreground))" }}>
                {msg.subject}
              </p>
            )}
            {hasRichBody ? (
              <div
                className="email-html-body"
                dangerouslySetInnerHTML={{ __html: msg.body_html }}
                style={{ whiteSpace: "normal" }}
              />
            ) : body ? (
              <div style={{ whiteSpace: "pre-wrap" }}>{body}</div>
            ) : (
              <p style={{ color: "hsl(var(--muted-foreground))", fontStyle: "italic", margin: 0 }}>
                (no message body)
              </p>
            )}

            {(msg.attachment_count > 0 || msg.attachment_count == null) && (
              <AttachmentList
                messageId={msg.id}
                expectedCount={msg.attachment_count || 0}
                isMine={false}
              />
            )}

            {isAdmin && (
              <div style={{ marginTop: "0.625rem", display: "flex", justifyContent: "flex-end" }}>
                <button
                  onClick={(e) => { e.stopPropagation(); onDelete(msg.id); }}
                  style={{
                    background: "none", border: "1px solid hsl(var(--border))",
                    borderRadius: "0.375rem",
                    padding: "0.25rem 0.5rem",
                    cursor: "pointer",
                    color: "hsl(var(--muted-foreground))",
                    fontSize: "0.6875rem",
                    display: "flex", alignItems: "center", gap: "0.25rem",
                  }}
                >
                  <Trash2 style={{ width: "0.75rem", height: "0.75rem" }} /> Delete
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
function MessageBubble({ msg, thread, contactName, isAdmin, onDelete, viewer }) {
  const isInternal = msg.direction === "internal";
  const isInbound = msg.direction === "inbound";
  const hasRichBody = !!(msg.body_html && msg.body_html.trim());
  const body = msg.body_text || (hasRichBody ? msg.body_html.replace(/<[^>]+>/g, " ").trim() : "") || "(No content)";
  const timeLabel = formatMsgTime(msg.created_date || msg.updated_date);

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
    const fromNameLooksReal = msg.from_name && !msg.from_name.includes("@") && !msg.from_name.includes("_");
    senderDisplay = viewerFullName || (fromNameLooksReal ? msg.from_name : null) || "Staff";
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
          {hasRichBody
            ? <div dangerouslySetInnerHTML={{ __html: msg.body_html }} />
            : body}
        </div>
        {(msg.attachment_count > 0 || msg.attachment_count == null) && (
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

export default function GHLThreadPanel({ thread, isInternal, isSupervisor, onThreadUpdated, onComposeNew }) {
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

  const sendInternalMutation = useMutation({
    mutationFn: async () => {
      if (!body.trim()) throw new Error("Message is required");
      await base44.entities.CommunicationMessage.create({
        thread_id: thread.id,
        channel: "internal",
        direction: "internal",
        from_email: user?.email || "",
        from_name: `${user?.first_name || ""} ${user?.last_name || ""}`.trim() || user?.email || "Unknown",
        body_text: body.trim(),
      });
      await base44.entities.CommunicationThread.update(thread.id, {
        last_message_at: new Date().toISOString(),
        status: "open",
      });
    },
    onSuccess: () => {
      setBody("");
      qc.invalidateQueries({ queryKey: ["thread-messages", thread?.id] });
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-internal"] });
      if (onThreadUpdated) onThreadUpdated();
    },
  });

  if (!thread) {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "0.75rem", color: "hsl(var(--muted-foreground))" }}>
        <MessageSquare style={{ width: "3rem", height: "3rem", opacity: 0.2 }} />
        <p style={{ fontSize: "0.875rem" }}>Select a conversation to view messages</p>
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
    const normalized = msg.created_date && !msg.created_date.endsWith("Z") ? msg.created_date + "Z" : msg.created_date;
    const day = normalized ? new Date(normalized).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" }) : null;
    if (day && day !== lastDay) {
      rendered.push(<DateDivider key={`div-${day}-${i}`} dateStr={msg.created_date} />);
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
    <div style={{
      display: "flex", flexDirection: "column", height: "100%", overflow: "hidden",
      background: "hsl(var(--background))",
    }}>
      {/* Thread Header */}
      <div style={{
        display: "flex", alignItems: "center", gap: "0.75rem",
        padding: "0.75rem 1.25rem",
        borderBottom: "1px solid hsl(var(--border))",
        background: "hsl(var(--card))",
        flexShrink: 0,
      }}>
        <div style={{
          width: "2.25rem", height: "2.25rem", borderRadius: "9999px",
          background: headerAvatar.bg, color: headerAvatar.text,
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: "0.8125rem", fontWeight: "700", flexShrink: 0,
        }}>
          {getInitials(headerName)}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 style={{
            fontSize: "0.875rem", fontWeight: "500",
            color: "hsl(var(--foreground))", margin: 0,
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          }}>
            {headerName}
          </h2>
          <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", marginTop: "0.125rem", fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))" }}>
            {deptColor && (
              <span style={{
                width: "0.5rem", height: "0.5rem", borderRadius: "9999px",
                background: deptColor.bg, flexShrink: 0,
              }} />
            )}
            <span style={{ textTransform: "capitalize" }}>
              {isInternalThread
                ? "Direct Message"
                : (thread.inbox_type === "personal"
                    ? "Personal Inbox"
                    : getDepartmentLabel(thread.department_key))}
            </span>
            <span style={{ opacity: 0.4 }}>•</span>
            <span>{channelLabel}</span>
            {!isInternalThread && (
              <>
                <span style={{ opacity: 0.4 }}>•</span>
                <span style={{ textTransform: "capitalize" }}>{thread.status}</span>
              </>
            )}
          </div>
        </div>

        {/* Right-side actions: star + ••• */}
        <div style={{ display: "flex", alignItems: "center", gap: "0.375rem", position: "relative" }}>
          <button
            title="Star"
            style={{
              width: "1.75rem", height: "1.75rem", borderRadius: "0.4rem",
              border: "1px solid hsl(var(--border))", background: "transparent",
              display: "flex", alignItems: "center", justifyContent: "center",
              cursor: "pointer", color: "hsl(var(--muted-foreground))",
            }}
          >
            <Star style={{ width: "0.875rem", height: "0.875rem" }} />
          </button>
          <button
            onClick={() => setMoreOpen(v => !v)}
            title="More"
            style={{
              width: "1.75rem", height: "1.75rem", borderRadius: "0.4rem",
              border: "1px solid hsl(var(--border))", background: "transparent",
              display: "flex", alignItems: "center", justifyContent: "center",
              cursor: "pointer", color: "hsl(var(--muted-foreground))",
            }}
          >
            <MoreHorizontal style={{ width: "0.875rem", height: "0.875rem" }} />
          </button>
          {moreOpen && (
            <div style={{
              position: "absolute", top: "calc(100% + 4px)", right: 0,
              background: "hsl(var(--card))", border: "1px solid hsl(var(--border))",
              borderRadius: "0.5rem", boxShadow: "0 4px 16px rgba(0,0,0,0.12)",
              zIndex: 50, minWidth: "180px", overflow: "hidden",
            }}>
              {!isInternalThread && onComposeNew && (
                <button
                  onClick={() => { setMoreOpen(false); onComposeNew(); }}
                  style={{ display: "flex", alignItems: "center", gap: "0.5rem", width: "100%", padding: "0.5rem 0.75rem", fontSize: "0.8125rem", background: "transparent", border: "none", cursor: "pointer", color: "hsl(var(--foreground))", textAlign: "left" }}
                >
                  <SquarePen style={{ width: "0.875rem", height: "0.875rem" }} /> New Email
                </button>
              )}
              <button
                disabled
                style={{ display: "flex", alignItems: "center", gap: "0.5rem", width: "100%", padding: "0.5rem 0.75rem", fontSize: "0.8125rem", background: "transparent", border: "none", color: "hsl(var(--muted-foreground)/0.5)", textAlign: "left", cursor: "not-allowed" }}
              >
                <Phone style={{ width: "0.875rem", height: "0.875rem" }} /> Call (coming soon)
              </button>
              {isAdmin && (
                <button
                  onClick={() => {
                    setMoreOpen(false);
                    if (window.confirm("Delete this entire conversation? This cannot be undone.")) deleteThreadMutation.mutate();
                  }}
                  style={{ display: "flex", alignItems: "center", gap: "0.5rem", width: "100%", padding: "0.5rem 0.75rem", fontSize: "0.8125rem", background: "transparent", border: "none", cursor: "pointer", color: "#dc2626", textAlign: "left" }}
                >
                  <Trash2 style={{ width: "0.875rem", height: "0.875rem" }} /> Delete Conversation
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Messages */}
      <div
        ref={scrollRef}
        style={{
          flex: 1, overflowY: "auto", padding: "1.25rem 1.5rem",
          background: "hsl(var(--muted)/0.25)",
        }}
      >
        {loadingMsgs ? (
          <div style={{ display: "flex", justifyContent: "center", padding: "2.5rem" }}>
            <div style={{ width: "1.25rem", height: "1.25rem", border: "2px solid hsl(var(--primary))", borderTopColor: "transparent", borderRadius: "9999px", animation: "spin 0.8s linear infinite" }} />
          </div>
        ) : messages.length === 0 ? (
          <p style={{ textAlign: "center", color: "hsl(var(--muted-foreground))", fontSize: "0.875rem", paddingTop: "2.5rem" }}>
            No messages in this thread yet
          </p>
        ) : rendered}
      </div>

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
            <textarea
              value={body}
              onChange={e => setBody(e.target.value)}
              placeholder="Send a message..."
              style={{
                width: "100%", minHeight: "50px", resize: "none",
                border: "1px solid hsl(var(--border))", borderRadius: "0.5rem",
                padding: "0.5rem 0.625rem", fontSize: "0.8125rem",
                background: "hsl(var(--muted)/0.3)", outline: "none",
                color: "hsl(var(--foreground))", boxSizing: "border-box",
              }}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (body.trim() && !isReadOnly) sendInternalMutation.mutate();
                }
              }}
            />
            <div style={{
              display: "flex", alignItems: "center", justifyContent: "space-between",
              marginTop: "0.4rem",
            }}>
              <span style={{ fontSize: "0.625rem", color: "hsl(var(--muted-foreground))" }}>
                Enter to send · Shift+Enter for new line
              </span>
              <button
                onClick={() => { if (!isReadOnly) sendInternalMutation.mutate(); }}
                disabled={isReadOnly || !body.trim() || sendInternalMutation.isPending}
                title={isReadOnly ? READ_ONLY_MESSAGE : undefined}
                style={{
                  display: "flex", alignItems: "center", gap: "0.375rem",
                  padding: "6px 14px", borderRadius: "0.4rem",
                  background: "#111", color: "#fff", border: "none",
                  fontSize: "0.75rem", fontWeight: "600",
                  cursor: isReadOnly ? "not-allowed" : "pointer",
                  opacity: (isReadOnly || !body.trim() || sendInternalMutation.isPending) ? 0.5 : 1,
                }}
              >
                {sendInternalMutation.isPending
                  ? <Loader2 style={{ width: "0.8125rem", height: "0.8125rem", animation: "spin 0.8s linear infinite" }} />
                  : <Send style={{ width: "0.8125rem", height: "0.8125rem" }} />}
                Send
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}