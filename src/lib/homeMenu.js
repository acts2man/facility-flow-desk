// Home menu: pure helpers for the 14-day cycle (migration 20270103170000_home_menu_recipes.sql).
export const MEAL_TYPES = [
  { value: "breakfast", label: "Breakfast" },
  { value: "lunch", label: "Lunch" },
  { value: "dinner", label: "Dinner" },
  { value: "snack", label: "Snack" },
];

// Day 1 to 14 repeat. Week 1 = days 1-7, week 2 = days 8-14; week 3 repeats week 1, week 4 repeats week 2.
export const CYCLE_LENGTH = 14;

// Which day of the cycle a calendar date falls on, counted from an anchor date (day 1). Dates are YYYY-MM-DD.
export function cycleDayFor(dateStr, anchorStr) {
  const toDays = (s) => {
    const [y, m, d] = String(s).split("-").map(Number);
    return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
  };
  const diff = toDays(dateStr) - toDays(anchorStr);
  return (((diff % CYCLE_LENGTH) + CYCLE_LENGTH) % CYCLE_LENGTH) + 1;
}

// slots from menu_cycle_get -> { [day_no]: { breakfast: [slot, ...], snack: [slot, slot], ... } }
// A meal can hold several entries (slot_no), e.g. two snacks in one day.
export function slotsByDay(slots) {
  const out = {};
  const list = (Array.isArray(slots) ? slots : []).slice().sort((a, b) => (a.slot_no || 1) - (b.slot_no || 1));
  for (const s of list) {
    ((out[s.day_no] ||= {})[s.meal_type] ||= []).push(s);
  }
  return out;
}

export function normalizeMenu(res) {
  if (!res || typeof res !== "object") return null;
  return {
    canEdit: !!res.can_edit,
    slots: Array.isArray(res.slots) ? res.slots : [],
    recipes: Array.isArray(res.recipes) ? res.recipes : [],
  };
}

// Day 1 of the cycle for EVERY home (a Monday), so all homes serve the same menu on the same date.
export const MENU_ANCHOR_DATE = "2027-01-04";

export function addDays(dateStr, n) {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}
