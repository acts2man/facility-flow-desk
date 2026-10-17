// Room type on the Vacancy Tracker: the plain-word label for each room, the
// values the "Change type" button may set, and the live Mismatch derivation.
//
// room.room_type (CHECK room_room_type_check): private | shared_male |
// shared_female | caregiver | office, or NULL. resident.gender
// (CHECK resident_gender_check): male | female | other, or NULL.
//
// Mismatch is derived live from the room's CURRENT residents (active
// assignment -> bed -> room), never stored. Only a recorded male or female
// can contradict a room: a female in shared_male, a male in shared_female.
// Private never contradicts. Blank / 'other' gender never contradicts; it is
// listed as "sex not recorded" in the change warning instead.
//
// The database twin of contradicts() lives in public.set_room_type()
// (supabase/migrations/20261012042818_set_room_type_rpc.sql).

/** Values the "Change type" button may set. Never caregiver / office. */
export const CHANGEABLE_ROOM_TYPES = ["shared_male", "shared_female", "private"];

const LABELS = {
  shared_male:   { label: "Male room",      tone: "male" },
  shared_female: { label: "Female room",    tone: "female" },
  private:       { label: "Private room",   tone: "private" },
  caregiver:     { label: "Caregiver room", tone: "staff" },
  office:        { label: "Office",         tone: "staff" },
};

const NOT_SET = { label: "Type not set", tone: "unset" };

/** Plain-word label + tone for a room_type. NULL / blank / unknown -> "Type not set". */
export function roomTypeLabel(roomType) {
  const key = typeof roomType === "string" ? roomType.trim() : "";
  return LABELS[key] || NOT_SET;
}

/** 'male' | 'female' | null (null = sex not recorded: blank, 'other', anything else). */
export function residentSex(resident) {
  const g = typeof resident?.gender === "string" ? resident.gender.trim().toLowerCase() : "";
  return g === "male" || g === "female" ? g : null;
}

/** Does a resident of this sex contradict this room type? */
export function contradicts(roomType, sex) {
  if (roomType === "shared_male") return sex === "female";
  if (roomType === "shared_female") return sex === "male";
  return false;
}

/** Current residents of a room who contradict `roomType`. */
export function roomMismatches(roomType, residents) {
  return (residents || []).filter((r) => r && contradicts(roomType, residentSex(r)));
}

/**
 * Warning rows for changing a room to `newType`: every current resident with
 * name and sex, flagged when they contradict. Residents with no recorded sex
 * show "sex not recorded" and are never flagged.
 */
export function roomChangeWarnings(newType, residents) {
  return (residents || []).filter(Boolean).map((r) => {
    const sex = residentSex(r);
    return {
      id: r.id,
      name: `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unnamed resident",
      sexLabel: sex || "sex not recorded",
      contradicts: contradicts(newType, sex),
    };
  });
}

/**
 * Can the Change type dialog save? A new, different, allowed type and a typed
 * reason are always required. When the new type contradicts anyone living in
 * the room, the acknowledgement checkbox must also be ticked.
 */
export function canSaveRoomTypeChange({ currentType, newType, reason, hasContradiction, acknowledged }) {
  if (!CHANGEABLE_ROOM_TYPES.includes(newType)) return false;
  if ((currentType || null) === newType) return false;
  if (!String(reason || "").trim()) return false;
  if (hasContradiction && !acknowledged) return false;
  return true;
}
