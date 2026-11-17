// Reply All recipient builder for the CRM email composer (ThreadComposer).
//
// Rules (owner spec, 2026-10-31):
//   - Replying to a message SOMEONE ELSE sent (direction "inbound"):
//       To = original sender + original To recipients
//       CC = original CC recipients
//   - Replying to a message WE sent (direction "outbound"): reuse that
//     message's To and CC as-is — never reply to ourselves.
//   - Our own mailbox address(es) are removed from both lists.
//   - Duplicates are removed (case-insensitive); an address already in To is
//     not repeated in CC.
//
// Stored recipient columns (communication_message.to_email / cc_email) are
// plain comma-separated address lists; "Name <addr>" is tolerated anyway.

function extractAddress(entry) {
  const s = String(entry || "").trim();
  const m = s.match(/<([^>]+)>/);
  return (m ? m[1] : s).trim();
}

export function splitAddressList(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(/[,;]/);
  return list.map(extractAddress).filter(Boolean);
}

/**
 * @param {object|null} source  the message being replied to
 *   ({ direction, from_email, to_email, cc_email })
 * @param {string[]} ownAddresses  our mailbox / user addresses to exclude
 * @returns {{ to: string[], cc: string[] }}
 */
export function buildReplyAllRecipients(source, ownAddresses = []) {
  if (!source) return { to: [], cc: [] };
  const own = new Set(
    ownAddresses.filter(Boolean).map(a => extractAddress(a).toLowerCase())
  );
  const isOurs = source.direction === "outbound";
  // When we sent it, the sender is us by definition — exclude it too.
  if (isOurs && source.from_email) own.add(extractAddress(source.from_email).toLowerCase());

  const seen = new Set();
  const take = (list) => {
    const out = [];
    for (const addr of list) {
      const key = addr.toLowerCase();
      if (own.has(key) || seen.has(key)) continue;
      seen.add(key);
      out.push(addr);
    }
    return out;
  };

  const toCandidates = isOurs
    ? splitAddressList(source.to_email)
    : [...splitAddressList(source.from_email), ...splitAddressList(source.to_email)];
  const to = take(toCandidates);
  const cc = take(splitAddressList(source.cc_email));
  return { to, cc };
}

// ---------------------------------------------------------------------------
// Plain Reply (owner spec, 2026-11-01)
//   - Answers the LATEST email message in the thread, whichever side sent it.
//     The old code only looked at the last INBOUND message, so a thread we
//     started (every message outbound) came up with To and the quote empty.
//   - Latest message from someone else → To = that sender.
//   - Latest message from us → To = whoever that message was sent to (its To
//     list). Never CC — that is what Reply All is for.
//   - Our own mailbox address(es) are never put in To.
//   - Subject = "Re: " + the source message's subject with any leading
//     Re:/Fwd: stripped (falls back to the thread subject).
// ---------------------------------------------------------------------------

/** The message a Reply / Reply All answers: the latest email, else the latest message. */
export function pickReplySource(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  return [...messages].reverse().find(m => m?.channel === "email") || messages[messages.length - 1];
}

/**
 * @param {object|null} source  the message being replied to
 * @param {string[]} ownAddresses  our mailbox / user addresses to exclude
 * @returns {string[]} To addresses
 */
export function buildReplyRecipients(source, ownAddresses = []) {
  if (!source) return [];
  const own = new Set(
    ownAddresses.filter(Boolean).map(a => extractAddress(a).toLowerCase())
  );
  const isOurs = source.direction === "outbound";
  if (isOurs && source.from_email) own.add(extractAddress(source.from_email).toLowerCase());
  const candidates = isOurs ? splitAddressList(source.to_email) : splitAddressList(source.from_email);
  const seen = new Set();
  const out = [];
  for (const addr of candidates) {
    const key = addr.toLowerCase();
    if (own.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(addr);
  }
  return out;
}

/** "Re: <subject>" with any number of leading Re:/Fwd: prefixes removed first. */
export function buildReplySubject(source, threadSubject = "") {
  const base = String(source?.subject || threadSubject || "")
    .replace(/^\s*((re|fwd?)\s*:\s*)+/i, "")
    .trim();
  return base ? `Re: ${base}` : "Re: (no subject)";
}
