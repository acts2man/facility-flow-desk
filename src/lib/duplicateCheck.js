// Duplicate person check — the one client entry point for
// public.find_possible_duplicate_people() (migration
// 20261029132630_duplicate_person_check.sql).
//
// The database is the source of truth: a BEFORE INSERT trigger on lead and
// resident refuses a strong match unless duplicate_override_reason is set, and
// stamps the matches + who/when itself. This file only asks the same question
// early so the form can show the panel before Save.
import { supabase } from "@/lib/supabaseClient";
import { format, parseISO } from "date-fns";

export const DUPLICATE_DEBOUNCE_MS = 500;

/** First name, last name and DOB all filled — the point where the live check runs. */
export function isCheckReady(firstName, lastName, dob) {
  return !!(String(firstName || "").trim() && String(lastName || "").trim() && String(dob || "").trim());
}

/** Calls the shared search. Throws the Supabase error unchanged. */
export async function findPossibleDuplicates({ firstName, lastName, dob, excludeKind = null, excludeId = null }) {
  const { data, error } = await supabase.rpc("find_possible_duplicate_people", {
    p_first: firstName || "",
    p_last: lastName || "",
    p_dob: dob || null,
    p_exclude_kind: excludeKind,
    p_exclude_id: excludeId,
  });
  if (error) throw error;
  return data || [];
}

/** Strong matches block Save; the rest (score >= 0.55) are a warning only. */
export function splitMatches(rows, { ignoreLeadId = null } = {}) {
  const list = (rows || []).filter((m) => !(ignoreLeadId && m.kind === "lead" && m.id === ignoreLeadId));
  return { strong: list.filter((m) => m.strong), weak: list.filter((m) => !m.strong) };
}

function prettyDate(d) {
  if (!d) return null;
  try { return format(parseISO(d), "MMM d, yyyy"); } catch { return d; }
}

export function formatDob(d) {
  return prettyDate(d) || "DOB not recorded";
}

/** "Active resident at <home>" / "Discharged <date> from <home>" / "Open lead — <stage>". */
export function matchStatusLine(m) {
  if (!m) return "";
  if (m.kind === "lead") return `Open lead — ${m.home_or_stage || "Lead"}`;
  const home = m.home_or_stage || "no home on file";
  if (m.status === "active") return `Active resident at ${home}`;
  if (m.status === "discharged") {
    const when = prettyDate(m.discharge_date);
    return `Discharged ${when ? `${when} ` : ""}from ${home}`;
  }
  const status = String(m.status || "unknown").replace(/_/g, " ");
  return `${status.charAt(0).toUpperCase()}${status.slice(1)} resident — ${home}`;
}

export function matchLink(m) {
  return m.kind === "lead" ? `/leads/${m.id}` : `/residents/${m.id}`;
}

/** The database refusal raised by guard_duplicate_person(). */
export function isDuplicateError(err) {
  return err?.hint === "duplicate_person" || /possible duplicate person/i.test(err?.message || "");
}

// ── Which override is the user claiming? ─────────────────────────────────────
// The database asks only for A REASON: guard_duplicate_person() refuses the
// insert when duplicate_override_reason is blank and otherwise stamps the
// matches, who/when and the Administrative note. It does NOT require the
// reason to say the person is different.
//
// The form used to offer one acknowledgement, "This is a different person", so
// an employee adding a FORMER RESIDENT who is coming back had a choice between
// a false statement and no path at all (TKT-01067). Reactivating the resident
// record is the other option, and it is gated on resident services, so a
// placement agent could not take it either. Hence a second, truthful
// acknowledgement. Both still require a reason, and the reason that reaches the
// database says which case it was, so the note on the record is honest.
export const OVERRIDE_DIFFERENT = "different_person";
export const OVERRIDE_RETURNING = "returning_person";

export const OVERRIDE_KINDS = [
  {
    kind: OVERRIDE_DIFFERENT,
    label: "This is a different person",
    prefix: "Different person",
    placeholder: "How do you know this is a different person?",
  },
  {
    kind: OVERRIDE_RETURNING,
    label: "This is the same person returning to our care",
    prefix: "Same person returning to our care",
    placeholder: "What is the new enquiry? (for example: family called about a new placement)",
  },
];

/** The "returning" acknowledgement only makes sense against an existing RESIDENT record. */
export function returningOverrideApplies(strong) {
  return (strong || []).some((m) => m?.kind === "resident");
}

/** The exact text stored in duplicate_override_reason. Null when there is nothing to store. */
export function composeOverrideReason(kind, text) {
  const body = String(text || "").trim();
  if (!body) return null;
  const spec = OVERRIDE_KINDS.find((k) => k.kind === kind);
  if (!spec) return null;
  return `${spec.prefix} - ${body}`;
}
