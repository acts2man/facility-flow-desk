// Quoted-original HTML for the CRM email composer (ThreadComposer).
// Moved verbatim out of ThreadComposer.jsx so it can be unit-tested; used by
// Reply, Reply All and Forward.

// Tiny HTML-escape so dictated text containing `<`, `>`, `&` doesn't
// accidentally inject markup into the contentEditable.
export const escapeForHtml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Build a quoted-original block in HTML. Mirrors the standard "On <date>,
 * <sender> wrote:" pattern that most mail clients emit so the reply renders
 * cleanly in the recipient's inbox.
 */
export function buildQuotedHtml(sourceMsg, options = {}) {
  if (!sourceMsg) return "";
  const senderName = sourceMsg.from_name || sourceMsg.from_email || "Unknown";
  const senderEmail = sourceMsg.from_email || "";
  let dateLabel = "";
  try {
    const norm = sourceMsg.created_date && !sourceMsg.created_date.endsWith("Z")
      ? sourceMsg.created_date + "Z" : sourceMsg.created_date;
    dateLabel = norm
      ? new Date(norm).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" })
      : "";
  } catch { /* noop */ }

  const hasHtml = !!(sourceMsg.body_html && sourceMsg.body_html.trim());
  const bodyHtml = hasHtml
    ? sourceMsg.body_html
    : `<p>${(sourceMsg.body_text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`;

  const intro = options.forwarding
    ? `<p style="color:#666; margin:0 0 8px;">---------- Forwarded message ----------<br>` +
      `From: <strong>${escapeForHtml(senderName)}</strong>${senderEmail ? ` &lt;${escapeForHtml(senderEmail)}&gt;` : ""}<br>` +
      `Date: ${escapeForHtml(dateLabel)}<br>` +
      (sourceMsg.subject ? `Subject: ${escapeForHtml(sourceMsg.subject)}<br>` : "") +
      (sourceMsg.to_email ? `To: ${escapeForHtml(sourceMsg.to_email)}` : "") +
      `</p>`
    : `<p style="color:#666; margin:0 0 8px;">On ${escapeForHtml(dateLabel)}, ${escapeForHtml(senderName)} wrote:</p>`;

  return `<div><br></div><div style="border-left: 2px solid #ccc; padding-left: 12px; color: #555;">${intro}${bodyHtml}</div>`;
}
