// Which walkthrough sections a home gets. Bedroom N is drawn only when the home has an Nth bedroom.
// The count is the same room list the Vacancy Tracker and occupancy screens use (public.room), counting
// resident bedrooms only: private and shared rooms, never the caregiver or office room, never an inactive room.
export const RESIDENT_ROOM_TYPES = ["private", "shared_male", "shared_female"];
export const DEFAULT_BEDROOMS = 4; // practice walkthroughs and a home whose rooms cannot be read
export const MAX_BEDROOMS = 10;

export function bedroomCount(rooms) {
  if (!Array.isArray(rooms)) return null;
  const n = rooms.filter((r) => RESIDENT_ROOM_TYPES.includes(r?.room_type) && r?.status !== "inactive").length;
  return Math.min(n, MAX_BEDROOMS);
}

const bedroomNo = (section) => {
  const m = /^bedroom_(\d+)$/.exec(section || "");
  return m ? Number(m[1]) : null;
};

/** Items for this home: Bedroom N beyond the home's count is dropped; Living Room 2 only when it was added or already has an answer. */
export function itemsForHome(items, { bedrooms, livingRoom2 = false } = {}) {
  const max = bedrooms == null ? DEFAULT_BEDROOMS : bedrooms;
  return (items || []).filter((it) => {
    const n = bedroomNo(it.section);
    if (n != null) return n <= max;
    if (it.section === "living_room_2") return !!livingRoom2;
    return true;
  });
}

/** green = every item answered; amber = answered but something needs attention; open = not finished. */
export function barState(progress, problems = 0) {
  if (!progress || !progress.total) return "open";
  if (progress.done < progress.total) return "open";
  return problems > 0 ? "attention" : "done";
}
