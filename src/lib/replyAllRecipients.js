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
