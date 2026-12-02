/**
 * Maintenance group: pure decision rules for the repair queue and the member
 * list. No network, no React. Contract: docs/overseer-portal/CONTRACT.md s5.
 */

export const NOT_AVAILABLE = "Not available yet.";
export const NO_ACCESS = "You do not have access to this.";

/** A Maintenance member (and only a member) may act on repairs. Leadership is read-only. */
export function canActOnRepairs(access) {
  return !!(access && access.is_maintenance_member);
}

/** Only exactly "required" blocks; anything else (including unknown) is optional. */
export function normalisePhotoSetting(setting) {
  return setting === "required" ? "required" : "optional";
}

/** Label above the photo picker in the Close dialog. */
export function photoLabel(setting) {
  return normalisePhotoSetting(setting) === "required"
    ? "Photo of the finished fix (required)"
    : "Photo of the finished fix (optional)";
}

/** Plain reason the Close button is disabled, or null when it may be pressed. */
export function closeBlockedReason({ setting, hasPhoto, note, busy }) {
  if (busy) return "Saving...";
  if (!String(note ?? "").trim()) return "Write a short note about what was done.";
  if (normalisePhotoSetting(setting) === "required" && !hasPhoto) {
    return "A photo of the finished fix is required before you can close this repair.";
  }
  return null;
}

export function closeEnabled(args) {
  return closeBlockedReason(args) === null;
}

/** Text for the acknowledgement chip. `formatTime` turns an ISO string into text. */
export function onItChip(repair, formatTime = (s) => String(s)) {
  if (repair && repair.on_it_at) {
    const who = repair.on_it_by_name ? ` by ${repair.on_it_by_name}` : "";
    return { tone: "ok", label: `On it since ${formatTime(repair.on_it_at)}${who}` };
  }
  return { tone: "warn", label: "Not acknowledged yet" };
}

/** Members shown in the list: active ones first, Primary on top. */
export function sortMembers(members) {
  return [...(members || [])].sort((a, b) => {
    if (!!a.is_primary !== !!b.is_primary) return a.is_primary ? -1 : 1;
    if (!!a.active !== !!b.active) return a.active ? -1 : 1;
    return String(a.name || a.email || "").localeCompare(String(b.name || b.email || ""));
  });
}

/** Refuse removing the last (only) Primary. Other members may be removed freely. */
export function removeGuard(members, userId) {
  const target = (members || []).find((m) => m.user_id === userId);
  if (!target) return { ok: false, error: "That person is not in the Maintenance group." };
  if (target.is_primary) {
    return {
      ok: false,
      error: "This person is the Primary. Make someone else the Primary first, then remove them.",
    };
  }
  return { ok: true };
}

/** Making someone Primary: not for someone who already is, and not for an inactive login. */
export function setPrimaryGuard(members, userId) {
  const target = (members || []).find((m) => m.user_id === userId);
  if (!target) return { ok: false, error: "That person is not in the Maintenance group." };
  if (target.is_primary) return { ok: false, error: "That person is already the Primary." };
  if (target.active === false) return { ok: false, error: "An inactive login cannot be the Primary." };
  return { ok: true };
}

/** Candidates for the add picker: not already a member, matching the search text. */
export function pickerCandidates(users, members, search) {
  const taken = new Set((members || []).map((m) => m.user_id));
  const q = String(search || "").trim().toLowerCase();
  return (users || [])
    .filter((u) => u && u.id && !taken.has(u.id))
    .filter((u) => u.is_active !== false)
    .map((u) => ({
      id: u.id,
      email: u.email || "",
      name: `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.full_name || u.email || "",
    }))
    .filter((u) => !q || `${u.name} ${u.email}`.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Repairs filtered for display (the RPC already filters by status; this is the client safety net). */
export function sortRepairs(repairs) {
  return [...(repairs || [])].sort((a, b) => {
    if (!!a.urgent !== !!b.urgent) return a.urgent ? -1 : 1;
    return String(a.due_date || "9999").localeCompare(String(b.due_date || "9999"));
  });
}
