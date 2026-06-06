/**
 * Contact name resolution.
 *
 * Resolves a display name + extra metadata for a thread or arbitrary email
 * by walking a priority chain of entities. CRITICALLY: thread.subject is
 * never used as a fallback — the subject is the email subject line, not
 * the contact's name. The previous code used it, which is why outbound
 * emails to known users showed "Hello again" as the contact name.
 *
 * Chain (in order):
 *   1. CommunicationContact (linked via thread.contact_id, or matched by email)
 *   2. User (matched by email or inbox_email)
 *   3. ResidentContact (matched by email)
 *   4. BillingContact (matched by email)
 *   5. Raw email address
 *   6. "Unknown"
 */

function pickContactEmail(thread) {
  // For inbound threads the relevant contact email is from_email of the
  // last inbound message; for outbound threads it's to_email. Both are
  // attached to the message records, but we also frequently have direct
  // candidates on the thread itself.
  if (!thread) return "";
  return (thread.contact_email || thread.to_email || "").trim();
}

function nameFromCommunicationContact(c) {
  if (!c) return "";
  const n = `${c.first_name || ""} ${c.last_name || ""}`.trim();
  if (n) return n;
  return c.email || "";
}

function nameFromUser(u) {
  if (!u) return "";
  const n = `${u.first_name || ""} ${u.last_name || ""}`.trim();
  if (n) return n;
  return u.email || "";
}

/**
 * Look up an email across all known directories.
 *
 * @param email — the email to look up (case-insensitive)
 * @param sources — bag of pre-fetched lists; pass any subset:
 *   { users, communicationContacts, residentContacts, billingContacts }
 * @returns { name, email, phone, source, record } | null
 */
export function resolveContactByEmail(email, sources = {}) {
  const norm = (email || "").toLowerCase().trim();
  if (!norm) return null;

  const {
    users = [],
    communicationContacts = [],
    residentContacts = [],
    billingContacts = [],
  } = sources;

  const cc = communicationContacts.find(
    c => (c.email || "").toLowerCase().trim() === norm,
  );
  if (cc) {
    return {
      name: nameFromCommunicationContact(cc),
      email: cc.email,
      phone: cc.phone || null,
      source: "communication_contact",
      record: cc,
    };
  }

  const u = users.find(
    x => (x.email || "").toLowerCase().trim() === norm
      || (x.inbox_email || "").toLowerCase().trim() === norm,
  );
  if (u) {
    return {
      name: nameFromUser(u),
      email: u.email,
      phone: u.phone || null,
      source: "user",
      record: u,
    };
  }

  const rc = residentContacts.find(
    c => (c.email || "").toLowerCase().trim() === norm,
  );
  if (rc) {
    return {
      name: rc.name || rc.email || norm,
      email: rc.email || norm,
      phone: rc.phone || null,
      source: "resident_contact",
      record: rc,
    };
  }

  const bc = billingContacts.find(
    c => (c.email || "").toLowerCase().trim() === norm,
  );
  if (bc) {
    return {
      name: bc.name || bc.email || norm,
      email: bc.email || norm,
      phone: bc.phone || null,
      source: "billing_contact",
      record: bc,
    };
  }

  return null;
}

/**
 * Resolve a display name for a thread row in the inbox / thread header.
 *
 * @param thread — the CommunicationThread
 * @param sources — { users, communicationContacts, residentContacts, billingContacts }
 * @param opts.contactById — pre-built map of CommunicationContact by id
 *   (used for thread.contact_id direct lookup before email matching)
 * @param opts.candidateEmails — extra candidate emails to try (e.g. lastInbound.from_email)
 * @returns string — never thread.subject, never null
 */
export function resolveThreadContactName(thread, sources = {}, opts = {}) {
  if (!thread) return "Unknown";

  // 1. Direct linked CommunicationContact via thread.contact_id.
  const byId = opts.contactById?.[thread.contact_id];
  if (byId) {
    const n = nameFromCommunicationContact(byId);
    if (n && !n.includes("@")) return n;
  }

  // 2. Walk every candidate email through the resolver.
  const seen = new Set();
  const tryEmails = [
    ...(opts.candidateEmails || []),
    pickContactEmail(thread),
    // If the linked contact gave us an email but no name, still try it.
    byId?.email,
  ].filter(Boolean);

  for (const e of tryEmails) {
    const norm = e.toLowerCase().trim();
    if (seen.has(norm)) continue;
    seen.add(norm);
    const hit = resolveContactByEmail(norm, sources);
    if (hit) return hit.name;
  }

  // 3. Fall back to the linked contact's email if any.
  if (byId?.email) return byId.email;

  // 4. Fall back to a raw email candidate (the recipient is more useful
  // than "Unknown").
  for (const e of tryEmails) {
    if (e && e.includes("@")) return e;
  }

  // Never return thread.subject — it's a different field.
  return "Unknown";
}
