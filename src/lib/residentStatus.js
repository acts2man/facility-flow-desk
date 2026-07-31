export const RESIDENT_STATUSES = [
  { value: "new",                  label: "New",                   color: "bg-gray-100 text-gray-600" },
  { value: "pre_assess_scheduled", label: "Pre-Assess Scheduled",  color: "bg-blue-100 text-blue-700" },
  { value: "pre_assess_complete",  label: "Pre-Assess Complete",   color: "bg-blue-200 text-blue-800" },
  { value: "in_person_scheduled",  label: "In-Person Scheduled",   color: "bg-indigo-100 text-indigo-700" },
  { value: "in_person_complete",   label: "In-Person Complete",    color: "bg-indigo-200 text-indigo-800" },
  { value: "facility_tour",        label: "Facility Tour",         color: "bg-violet-100 text-violet-700" },
  { value: "decision_pending",     label: "Decision Pending",      color: "bg-amber-100 text-amber-700" },
  { value: "placed",               label: "Placed",                color: "bg-emerald-100 text-emerald-700" },
  { value: "active",               label: "Active",                color: "bg-emerald-100 text-emerald-700" },
  { value: "pending",              label: "Pending",               color: "bg-amber-100 text-amber-700" },
  { value: "hospitalized",         label: "Hospitalized",          color: "bg-orange-100 text-orange-700" },
  { value: "er",                   label: "ER",                    color: "bg-red-200 text-red-800" },
  { value: "pending_vacancy",      label: "Pending Vacancy",       color: "bg-yellow-100 text-yellow-700" },
  { value: "discharged",           label: "Discharged",            color: "bg-slate-100 text-slate-600", terminal: true },
  { value: "voluntary_left",       label: "Voluntary Left",        color: "bg-slate-100 text-slate-600", terminal: true },
  { value: "evicted",              label: "Evicted",               color: "bg-red-100 text-red-600", terminal: true },
  { value: "deceased",             label: "Deceased",              color: "bg-gray-200 text-gray-700", terminal: true },
  { value: "archived",             label: "Archived",              color: "bg-gray-100 text-gray-400", terminal: true },
];

// ── LIVE (in-house) resident statuses ───────────────────────────────────────
// 'placed' is NOT a pipeline stage — a placed resident is physically in a bed,
// with an open stay and active billing, exactly like an 'active' one. The two
// values are historical duplicates that both mean "living here right now".
//
// Filtering occupancy / census / vacancy / bed-availability on status='active'
// alone therefore silently drops every 'placed' resident. Use this constant for
// any such filter. The SQL half of the same definition is
// public.live_resident_statuses() (see the atomic-discharge migration) — keep
// the two in sync.
//
// NOT for billing or clinical filters: those may legitimately want 'active'
// only, and are left alone on purpose.
export const LIVE_RESIDENT_STATUSES = ["active", "placed"];

export function isLiveResidentStatus(status) {
  return LIVE_RESIDENT_STATUSES.includes(status);
}

const statusMap = Object.fromEntries(RESIDENT_STATUSES.map(s => [s.value, s]));

export function getResidentStatus(value) {
  return statusMap[value] || { value, label: value, color: "bg-gray-100 text-gray-600" };
}

export function isInactiveResident(status) {
  const e = RESIDENT_STATUSES.find(s => s.value === status);
  return !!(e && e.terminal);
}

export function calcAge(dob) {
  if (!dob) return null;
  const today = new Date();
  const birth = new Date(dob);
  let age = today.getFullYear() - birth.getFullYear();
  if (today.getMonth() < birth.getMonth() || (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate())) age--;
  return age;
}