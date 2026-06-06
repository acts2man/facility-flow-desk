/**
 * CRM Outbound Email Handler
 * Manages sending replies through departments and logging them as CommunicationMessages
 */

import { getDepartmentEmailConfig } from "./departmentEmailConfig";

/**
 * Build email headers for threading
 * @param {object} thread - CommunicationThread to reply to
 * @param {object} message - Original CommunicationMessage being replied to (optional)
 * @returns {object} Headers object with In-Reply-To and References
 */
export function buildThreadingHeaders(thread, message = null) {
  const headers = {};

  if (message?.message_id) {
    headers["In-Reply-To"] = message.message_id;
  }

  // References should include the full chain of message IDs
  const references = [];
  if (message?.references && Array.isArray(message.references)) {
    references.push(...message.references);
  }
  if (message?.message_id && !references.includes(message.message_id)) {
    references.push(message.message_id);
  }

  if (references.length > 0) {
    headers["References"] = references.join(" ");
  }

  return headers;
}

/**
 * Prepare outbound email data for a department reply
 * @param {string} departmentKey - e.g., "billing"
 * @param {object} recipientEmail - Recipient email
 * @param {string} subject - Email subject
 * @param {object} options - Additional options
 *   - thread: CommunicationThread to reply to
 *   - message: Original CommunicationMessage being replied to
 *   - replyToOverride: Override reply-to address
 * @returns {object|null} Email data or null if department not configured
 */
export function prepareOutboundEmailData(departmentKey, recipientEmail, subject, options = {}) {
  const config = getDepartmentEmailConfig(departmentKey);

  if (!config) {
    console.warn(`[CRM Outbound] Department '${departmentKey}' not configured`);
    return null;
  }

  const emailData = {
    from_email: config.public_email,
    reply_to: options.replyToOverride || config.reply_to_email,
    to: recipientEmail,
    subject,
    department_key: departmentKey,
  };

  // Add threading headers if replying to a thread
  if (options.thread) {
    const headers = buildThreadingHeaders(options.thread, options.message);
    if (Object.keys(headers).length > 0) {
      emailData.headers = headers;
    }
  }

  return emailData;
}

/**
 * Log an outbound message to CommunicationMessage
 * Call this after the email has been successfully sent via Resend
 * @param {object} base44 - Base44 SDK client
 * @param {string} threadId - CommunicationThread ID
 * @param {object} emailData - Email data (from prepareOutboundEmailData or manual)
 * @param {string} bodyText - Plain text body
 * @param {string} bodyHtml - HTML body (optional)
 * @returns {Promise<object>} Created CommunicationMessage
 */
export async function logOutboundMessage(base44, threadId, emailData, bodyText, bodyHtml = null) {
  const messageData = {
    thread_id: threadId,
    channel: "email",
    direction: "outbound",
    from_email: emailData.from_email,
    to_email: emailData.to,
    subject: emailData.subject,
    body_text: bodyText,
    body_html: bodyHtml || null,
    attachment_count: 0,
  };

  // Preserve threading headers if provided
  if (emailData.headers) {
    if (emailData.headers["In-Reply-To"]) {
      messageData.in_reply_to = emailData.headers["In-Reply-To"];
    }
    if (emailData.headers["References"]) {
      messageData.references = emailData.headers["References"].split(" ");
    }
  }

  const created = await base44.entities.CommunicationMessage.create(messageData);
  return created;
}