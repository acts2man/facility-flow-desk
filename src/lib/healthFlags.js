// Shared health-flag catalog + color convention.
//
// Flag colors are NOT stored in the database. The app convention is a
// name -> Tailwind-class lookup, unified here so HealthFlagsSection (resident
// profile) and Occupancy (bed cards) render identical colors.
//
// IMPORTANT: the keys below MUST match the exact name stored in the
// `health_flag` table, CASE-SENSITIVE. A casing mismatch falls through to the
// gray default (this is exactly the bug the old Occupancy map had).

// Ordered canonical set — the standard flags, in display order.
export const STANDARD_HEALTH_FLAGS = [
  { name: "SPECIAL DIET",     bg: "bg-teal-500",   text: "text-white" },
  { name: "FOOD/MED ALLERGY", bg: "bg-yellow-400", text: "text-gray-900" },
  { name: "AWOL",             bg: "bg-orange-500", text: "text-white" },
  { name: "BEHAVIOR",         bg: "bg-red-600",    text: "text-white" },
  { name: "GUIDELINES ONLY",  bg: "bg-purple-600", text: "text-white" },
  { name: "DEMENTIA",         bg: "bg-pink-500",   text: "text-white" },
  { name: "FALL RISK",        bg: "bg-blue-500",   text: "text-white" },
  // Sensitive: the database hides this flag from every role that cannot manage sensitive resident data
  // (can_manage_sensitive_resident_data), so only those seats ever receive it.
  { name: "HIV/AIDS",         bg: "bg-rose-700",   text: "text-white" },
  // Added in the catalog after the original set; each has its own color (owner request 2026-12-22).
  { name: "OXYGEN",                              bg: "bg-sky-500",     text: "text-white" },
  { name: "HOSPICE",                             bg: "bg-slate-700",   text: "text-white" },
  { name: "Traumatic Brain Injury",              bg: "bg-indigo-600",  text: "text-white" },
  { name: "Mild Cognitive",                      bg: "bg-fuchsia-500", text: "text-white" },
  { name: "Not Cognitive",                       bg: "bg-zinc-400",    text: "text-gray-900" },
  { name: "Non-ambulatory, manual wheelchair",   bg: "bg-cyan-700",    text: "text-white" },
  { name: "Home Health",                         bg: "bg-lime-500",    text: "text-gray-900" },
  { name: "PAROLE",                              bg: "bg-amber-800",   text: "text-white" },
  { name: "Unable to leave facility unassisted", bg: "bg-violet-600",  text: "text-white" },
  { name: "Spanish",                             bg: "bg-green-600",   text: "text-white" },
  { name: "Wandering Behavior",                  bg: "bg-orange-700",  text: "text-white" },
  { name: "Sundowning Behavior",                 bg: "bg-purple-900",  text: "text-white" },
  { name: "Self Neglect - Diet",                 bg: "bg-emerald-800", text: "text-white" },
  // Self-neglect is a behavior; the flag says WHAT is neglected (meeting notes, Dec 2026). Migration 20270103160500.
  { name: "Self Neglect - Medications",          bg: "bg-emerald-700", text: "text-white" },
  { name: "Self Neglect - Mobility",             bg: "bg-emerald-600", text: "text-white" },
  // Either one puts "Reposition every 2 hours" on the MAR (migration 20261230194700).
  { name: "BEDRIDDEN",                           bg: "bg-stone-700",   text: "text-white" },
  { name: "PRESSURE WOUND",                      bg: "bg-red-900",     text: "text-white" },
];

export const STANDARD_HEALTH_FLAG_NAMES = STANDARD_HEALTH_FLAGS.map(f => f.name);

const FLAG_BY_NAME = Object.fromEntries(STANDARD_HEALTH_FLAGS.map(f => [f.name, f]));

const DEFAULT_FLAG_COLOR = "bg-gray-400 text-white";

// Returns "<bg> <text>" for an exact (case-sensitive) standard name, else the
// gray default for non-standard / free-text flags.
export function getFlagColorClass(name) {
  const f = FLAG_BY_NAME[name];
  return f ? `${f.bg} ${f.text}` : DEFAULT_FLAG_COLOR;
}

// Sort key: index in the canonical order, or 999 for non-standard names so
// they sort after the standards.
export function flagSortIndex(name) {
  const i = STANDARD_HEALTH_FLAG_NAMES.indexOf(name);
  return i === -1 ? 999 : i;
}
