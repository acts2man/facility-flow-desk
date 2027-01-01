// Date / time and "emails around this one" rules for the Emails screen.
// Pure functions (no React, no network) so they can be tested. All times are
// shown in Pacific time (CLAUDE.md rule 10).

export const PACIFIC_TZ = "America/Los_Angeles";

/** Parse a database timestamp. Returns a Date or null (never Invalid Date). */
export function parseEmailTimestamp(value) {
  if (value == null) return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  let s = String(value).trim();
  if (!s) return null;
  s = s.replace(" ", "T");
  if (s.includes("T")) s = s.replace(/([+-]\d{2})$/, "$1:00");
  if (!/([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) s = `${s}Z`;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

const dayKey = (d) => d.toLocaleDateString("en-US", { timeZone: PACIFIC_TZ });
const timePart = (d) =>
  d.toLocaleTimeString("en-US", { timeZone: PACIFIC_TZ, hour: "numeric", minute: "2-digit", hour12: true });

/**
 * Date AND time, always. "Today, 9:41 AM", "Yesterday, 4:05 PM", "Dec 20, 9:41 AM",
 * and with the year when it is not this year ("Dec 20, 2025, 9:41 AM").
 */
export function formatEmailDateTime(value, now = new Date()) {
  const d = parseEmailTimestamp(value);
  if (!d) return "";
  const day = dayKey(d);
  if (day === dayKey(now)) return `Today, ${timePart(d)}`;
  if (day === dayKey(new Date(now.getTime() - 86400000))) return `Yesterday, ${timePart(d)}`;
  const year = (x) => x.toLocaleDateString("en-US", { timeZone: PACIFIC_TZ, year: "numeric" });
  const date = d.toLocaleDateString("en-US", {
    timeZone: PACIFIC_TZ, month: "short", day: "numeric",
    ...(year(d) !== year(now) ? { year: "numeric" } : {}),
  });
  return `${date}, ${timePart(d)}`;
}

/** Long form with weekday, for tooltips: "Mon, Dec 22, 2026, 9:41 AM". */
export function formatEmailDateTimeLong(value) {
  const d = parseEmailTimestamp(value);
  if (!d) return "";
  return d.toLocaleString("en-US", {
    timeZone: PACIFIC_TZ, weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

/** Lower-cased address of whoever the thread is with, or "". */
export function threadSenderEmail(thread) {
  const raw = thread?.last_inbound_email || thread?.from_email || thread?.contact_email || thread?.to_email || "";
  return String(raw).trim().toLowerCase();
}

/** Text a search box can match against a date: "dec 22", "12/22", "dec 22, 9:41 am". */
export function searchableDateText(value) {
  const d = parseEmailTimestamp(value);
  if (!d) return "";
  const parts = d.toLocaleDateString("en-US", { timeZone: PACIFIC_TZ, month: "numeric", day: "numeric", year: "numeric" });
  return `${formatEmailDateTime(d)} ${formatEmailDateTimeLong(d)} ${parts}`.toLowerCase();
}

/**
 * Does a thread match what was typed in the search box? Name, subject, preview,
 * the sender address and the date/time all count, so staff can find a code
 * email that has no resident name in it by typing the sender or the day.
 */
export function threadMatchesSearch(thread, name, query, bodyHitIds) {
  const words = searchWords(query);
  if (!words.length) return true;
  if (bodyHitIds && bodyHitIds.has(thread?.id)) return true;
  const hay = [
    name,
    thread?.subject,
    thread?.last_message_preview,
    threadSenderEmail(thread),
    searchableDateText(thread?.last_message_at),
  ].filter(Boolean).join(" \n ").toLowerCase();
  // Every typed word must appear somewhere (any order), like Gmail.
  return words.every((w) => wordInText(w, hay));
}

/** A word of 2+ letters matches anywhere; a one-letter word must stand alone (so "J" does not match every email). */
export function wordInText(w, hay) {
  if (w.length > 1) return hay.includes(w);
  return new RegExp(`(^|[^a-z0-9])${w.replace(/[^a-z0-9]/g, "\\$&")}([^a-z0-9]|$)`).test(hay);
}

/** Lower-cased words typed in a search box ("Jane Doe BILL" -> ["j","white","bill"]). */
export function searchWords(query) {
  return String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Emails received near this one. Looks only at the threads already loaded for
 * this person (so it can never show a thread they may not open). Same sender
 * first, then closest in time. Returns [{ thread, minutes, sameSender }].
 */
export function findRelatedThreads(thread, allThreads, { windowMinutes = 120, limit = 8 } = {}) {
  const base = parseEmailTimestamp(thread?.last_message_at);
  if (!thread || !base || !Array.isArray(allThreads)) return [];
  const sender = threadSenderEmail(thread);
  const out = [];
  for (const t of allThreads) {
    if (!t || t.id === thread.id) continue;
    const ts = parseEmailTimestamp(t.last_message_at);
    if (!ts) continue;
    const minutes = Math.round((ts.getTime() - base.getTime()) / 60000);
    if (Math.abs(minutes) > windowMinutes) continue;
    out.push({ thread: t, minutes, sameSender: !!sender && threadSenderEmail(t) === sender });
  }
  out.sort((a, b) =>
    (a.sameSender === b.sameSender ? 0 : a.sameSender ? -1 : 1) ||
    Math.abs(a.minutes) - Math.abs(b.minutes));
  return out.slice(0, limit);
}

/** "3 min before", "1 hr 5 min after", "same time". */
export function describeOffset(minutes) {
  if (!minutes) return "same time";
  const m = Math.abs(minutes);
  const h = Math.floor(m / 60);
  const rest = m % 60;
  const span = h ? `${h} hr${rest ? ` ${rest} min` : ""}` : `${m} min`;
  return `${span} ${minutes < 0 ? "before" : "after"}`;
}
