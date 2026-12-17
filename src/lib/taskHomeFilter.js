// Home filter for the Tasks page: one switch for every list, so an overseer can look at one home at a time.
// A task belongs to a home through task.facility_id (the home the task was raised for).
export const HOME_FILTER_ALL = "all";

export function filterTasksByHome(tasks, homeId) {
  const list = Array.isArray(tasks) ? tasks : [];
  if (!homeId || homeId === HOME_FILTER_ALL) return list;
  return list.filter((t) => t?.facility_id === homeId);
}

// Only homes that actually appear on a task, in home-number order (a picker of every home would be unusable).
export function homeFilterOptions(tasks, facilities) {
  const ids = new Set((Array.isArray(tasks) ? tasks : []).map((t) => t?.facility_id).filter(Boolean));
  const num = (f) => {
    const n = parseInt(String(f?.home_number ?? "").replace(/\D/g, ""), 10);
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
  };
  return (Array.isArray(facilities) ? facilities : [])
    .filter((f) => ids.has(f.id))
    .sort((a, b) => num(a) - num(b) || String(a.name || "").localeCompare(String(b.name || "")));
}
