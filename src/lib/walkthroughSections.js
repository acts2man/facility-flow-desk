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

/**
 * Beds in the home, for the food supply hint (owner rule 2026-12-29: 3 meals a day x days x beds). Counts the bed rows (the Vacancy
 * Tracker's beds) in the resident bedrooms (same rooms as bedroomCount), not inactive; when the beds could not be read, falls back to
 * the rooms' capacity. null when nothing can be counted.
 */
export function bedCount(rooms, beds = null) {
  if (!Array.isArray(rooms)) return null;
  const bedrooms = rooms.filter((r) => RESIDENT_ROOM_TYPES.includes(r?.room_type) && r?.status !== "inactive");
  let n = 0;
  if (Array.isArray(beds)) {
    const ids = new Set(bedrooms.map((r) => r.id));
    n = beds.filter((b) => ids.has(b?.room_id) && b?.status !== "inactive").length;
  } else {
    for (const r of bedrooms) {
      const c = Number(r?.capacity);
      if (Number.isInteger(c) && c > 0) n += c;
    }
  }
  return n > 0 ? n : null;
}

/** The food supply item (P25) and the meals it asks for: 3 meals a day x beds x 2 days (perishable) and x 7 days (non-perishable). */
export const FOOD_SUPPLY_ITEM = "P25";
export const MEALS_PER_DAY = 3;
export function foodSupplyLine(beds) {
  if (!Number.isInteger(beds) || beds <= 0) return null;
  return `This home has ${beds} beds: 2 days = ${MEALS_PER_DAY} x ${beds} x 2 = ${MEALS_PER_DAY * beds * 2} meals of perishable food; `
    + `7 days = ${MEALS_PER_DAY} x ${beds} x 7 = ${MEALS_PER_DAY * beds * 7} meals of non-perishable food.`;
}

const bedroomNo = (section) => {
  const m = /^bedroom_(\d+)$/.exec(section || "");
  return m ? Number(m[1]) : null;
};

/**
 * Items for this home: Bedroom N beyond the home's count is dropped; Living Room 2 only when it was added or already has an
 * answer; the caregiver-room rows (SR02) only when the home has a caregiver room (Home Setup says 0 = no Caregiver Room section;
 * not set = keep it).
 */
export function itemsForHome(items, { bedrooms, livingRoom2 = false, caregiverRooms = null, fireExtinguisherOnFile = false, beds = null } = {}) {
  const max = bedrooms == null ? DEFAULT_BEDROOMS : bedrooms;
  const food = foodSupplyLine(beds);
  return (items || []).map((it) => (food && it.code === FOOD_SUPPLY_ITEM
    ? { ...it, check_text: `${it.check_text ? `${it.check_text} ` : ""}${food}` }
    : it)).filter((it) => {
    const n = bedroomNo(it.section);
    if (n != null) return n <= max;
    if (it.section === "living_room_2") return !!livingRoom2;
    if (CAREGIVER_ROOM_ITEMS.includes(it.code) && caregiverRooms === 0) return false;
    if (it.code === FIRE_EXTINGUISHER_DATE_ITEM && fireExtinguisherOnFile) return false;
    return true;
  });
}

/** Items in the Caregiver Room section that are left out when Home Setup says the home has no caregiver room: the rows (SR02) and the whole-room photo (SR00). */
export const CAREGIVER_ROOM_ITEMS = ["SR02", "SR00"];

/**
 * The walkthrough item that checks the fire extinguisher's service date (owner decision 2026-12-29: when the CRM has the home's
 * expiration date, that check comes off the walkthrough). P29, the in-person check (charged, easy to reach), always stays.
 */
export const FIRE_EXTINGUISHER_DATE_ITEM = "KD07";
/**
 * True when Home Setup's read says the home's latest fire extinguisher expiration (Operations > Fire Extinguishers) is today or
 * later, Pacific. No date, an unreadable setup, or an expired date = false (the item is asked).
 */
export function fireExtinguisherOnFile(setup, todayYmd) {
  const d = setup && typeof setup === "object" ? String(setup.fire_extinguisher_expires || "").slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !todayYmd) return false;
  return d >= String(todayYmd).slice(0, 10);
}

/** A Home Setup count as a whole number 0..20, or null when it is not set or not a number. */
export function setupCount(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? Math.min(n, 20) : null;
}

/**
 * The rows a "one row each" room item starts with, from the home's Home Setup (owner decision 2026-12-18):
 * P21B one row per bathroom, SR02 one row per caregiver room. Count not set = one row (she can add more); 0 = none.
 * Any other item: null (not filled from setup).
 */
export const SETUP_ROW_ITEMS = { P21B: { key: "bathrooms", name: "Bathroom" }, SR02: { key: "staff_rooms", name: "Caregiver room" } };
export function setupRowNames(item, setup) {
  const spec = SETUP_ROW_ITEMS[item?.code];
  if (!spec) return null;
  const n = setupCount(setup?.[spec.key]);
  const count = n == null ? 1 : n;
  return Array.from({ length: count }, (_, i) => `${spec.name} ${i + 1}`);
}

/**
 * done (green) = every item answered and nothing needs attention; attention (orange) = every item answered but something needs attention;
 * partial (yellow) = started, not finished; open (grey) = nothing answered yet.
 */
export function barState(progress, problems = 0) {
  if (!progress || !progress.total) return "open";
  if (progress.done === 0) return "open";
  if (progress.done < progress.total) return "partial";
  return problems > 0 ? "attention" : "done";
}

/** Tailwind classes for a section bar in each state. */
export const BAR_CLASS = {
  open: "border-slate-300 bg-slate-100 text-slate-900",
  partial: "border-yellow-500 bg-yellow-300 text-yellow-950",
  attention: "border-orange-600 bg-orange-500 text-white",
  done: "border-green-600 bg-green-600 text-white",
};

// The order the overseer walks the home (Troy, 2026-12-17). A section not in this list goes after these, in its usual order.
export const SECTION_ORDER = [
  "exterior_front", "compliance", "kitchen_dining", "living_room", "living_room_2", "hallways",
  "bedroom_1", "bedroom_2", "bedroom_3", "bedroom_4", "bedroom_5", "bedroom_6", "bedroom_7", "bedroom_8", "bedroom_9", "bedroom_10",
  "bathrooms", "staff_room", "laundry", "garage", "toxins", "forms", "resident_check", "resident_care", "exterior_rear",
];
export const SECTION_LABEL_OVERRIDES = {
  exterior_front: "Exterior of home",
  staff_room: "Caregiver room",
  exterior_rear: "Rear Exterior of Home",
  kitchen_dining: "Kitchen and Dining",
};

/** Sections (from groupSections) in walking order, with the agreed labels. */
export function orderSections(sections) {
  const rank = (k) => { const i = SECTION_ORDER.indexOf(k); return i === -1 ? SECTION_ORDER.length : i; };
  return (sections || [])
    .map((s, i) => ({ s, i }))
    .sort((a, b) => rank(a.s.section) - rank(b.s.section) || a.i - b.i)
    .map(({ s }) => (SECTION_LABEL_OVERRIDES[s.section] ? { ...s, label: SECTION_LABEL_OVERRIDES[s.section] } : s));
}

/**
 * The rooms of a walkthrough (owner rule 2026-12-29: at least one whole-room photo of every room the home has). Each one starts with a
 * whole-room photo item. walkthrough_submit (migration 20261230235700) owes that photo for every room on screen (itemsForHome), even
 * when nothing else in the room was answered: kitchen and dining, hallways, living room and bathrooms always; bedrooms up to the
 * home's count; Living Room 2 when Home Setup says 2 or more living rooms (or when it was added); the caregiver room unless Home Setup
 * says none. Laundry and garage ask for a photo only when it is answered (N/A allowed).
 */
export const ROOM_SECTIONS = [
  "kitchen_dining", "hallways", "living_room", "living_room_2",
  "bedroom_1", "bedroom_2", "bedroom_3", "bedroom_4", "bedroom_5", "bedroom_6", "bedroom_7", "bedroom_8", "bedroom_9", "bedroom_10",
  "bathrooms", "staff_room", "laundry", "garage",
];

/** True when the home's Home Setup has never been saved: the read answered, with no count at all. Unread / practice = false. */
export function homeSetupMissing(setup) {
  if (!setup || typeof setup !== "object") return false;
  return setupCount(setup.living_rooms) == null && setupCount(setup.staff_rooms) == null && setupCount(setup.bathrooms) == null;
}

/**
 * For a home with no Home Setup saved: the rooms (by their section name, in walkthrough order) with no answer at all. The CRM cannot
 * tell which of them the home has, so the Review step lists them as a warning (it never stops Submit). [] when Home Setup is saved.
 * knownItems: every item the home can have (useHomeWalkthroughItems' knownItems, Living Room 2 included).
 */
export function roomsNotChecked(knownItems, answers, setup) {
  if (!homeSetupMissing(setup) || !Array.isArray(knownItems)) return [];
  const answered = new Set(knownItems.filter((i) => answers?.[i.id]?.status).map((i) => i.section));
  const out = [];
  for (const section of SECTION_ORDER.filter((x) => ROOM_SECTIONS.includes(x))) {
    const it = knownItems.find((i) => i.section === section);
    if (it && !answered.has(section)) out.push(SECTION_LABEL_OVERRIDES[section] || it.section_label || section);
  }
  return out;
}
