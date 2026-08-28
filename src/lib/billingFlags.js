// Billing-flag color convention.
//
// UNLIKE health flags, a billing flag's color is a real COLUMN on the
// `billing_flag` table (a token such as "emerald" / "amber" / "slate"). This
// module maps that TOKEN to Tailwind classes.
//
// The lookup is keyed by the COLOR TOKEN, never by the flag NAME. That is the
// whole point: src/lib/healthFlags.js keys its map by name, so any flag an
// admin creates that isn't one of the seven hard-coded names falls through to
// gray. Billing flags are admin-editable from Settings > Billing Flags, so a
// name-keyed map would break every new flag on the day it was created.
//
// The class strings below are written out in full (no interpolation) so
// Tailwind's content scanner keeps them in the build.

// Chip styling — solid fill + readable text, matching the health-flag chip
// convention (Badge + `border-transparent`).
const CHIP_CLASSES = {
  emerald: "bg-emerald-600 text-white",
  teal: "bg-teal-500 text-white",
  blue: "bg-blue-500 text-white",
  purple: "bg-purple-600 text-white",
  red: "bg-red-600 text-white",
  orange: "bg-orange-500 text-white",
  amber: "bg-amber-400 text-gray-900",
  green: "bg-green-600 text-white",
  slate: "bg-slate-500 text-white",
};

// Soft variant — same hue at badge weight, used where a solid chip would shout
// (the Income tab's read-only status badge).
const SOFT_CLASSES = {
  emerald: "bg-emerald-50 text-emerald-700 border-emerald-200",
  teal: "bg-teal-50 text-teal-700 border-teal-200",
  blue: "bg-blue-50 text-blue-700 border-blue-200",
  purple: "bg-purple-50 text-purple-700 border-purple-200",
  red: "bg-red-50 text-red-700 border-red-200",
  orange: "bg-orange-50 text-orange-700 border-orange-200",
  amber: "bg-amber-50 text-amber-700 border-amber-200",
  green: "bg-green-50 text-green-700 border-green-200",
  slate: "bg-slate-50 text-slate-700 border-slate-200",
};

// Solid swatch for the Settings color picker.
const SWATCH_CLASSES = {
  emerald: "bg-emerald-600",
  teal: "bg-teal-500",
  blue: "bg-blue-500",
  purple: "bg-purple-600",
  red: "bg-red-600",
  orange: "bg-orange-500",
  amber: "bg-amber-400",
  green: "bg-green-600",
  slate: "bg-slate-500",
};

const DEFAULT_CHIP = "bg-gray-400 text-white";
const DEFAULT_SOFT = "bg-gray-50 text-gray-700 border-gray-200";
const DEFAULT_SWATCH = "bg-gray-400";

/** The color tokens the `billing_flag.color` column uses today. */
export const BILLING_FLAG_COLORS = Object.keys(CHIP_CLASSES);

/** Chip classes ("<bg> <text>") for a color token; gray for an unknown token. */
export function getBillingFlagChipClass(color) {
  return CHIP_CLASSES[color] || DEFAULT_CHIP;
}

/** Soft badge classes for a color token; gray for an unknown token. */
export function getBillingFlagSoftClass(color) {
  return SOFT_CLASSES[color] || DEFAULT_SOFT;
}

/** Background-only swatch class for a color token (Settings picker). */
export function getBillingFlagSwatchClass(color) {
  return SWATCH_CLASSES[color] || DEFAULT_SWATCH;
}

/**
 * Sort comparator for a resident's chips: group.sort_order, then
 * flag.sort_order, then name. `flagById` / `groupByKey` are lookup maps built
 * from the billing_flag and billing_flag_group catalogs; a row whose catalog
 * entry is missing sorts last rather than throwing.
 *
 * @param {object} flagById   billing_flag.id -> billing_flag row
 * @param {object} groupByKey billing_flag_group.key -> group row
 */
export function makeResidentFlagComparator(flagById, groupByKey) {
  const rank = (rbf) => {
    const flag = flagById[rbf.billing_flag_id];
    const groupKey = flag?.group_key || rbf.group_key;
    const group = groupByKey[groupKey];
    return [
      group?.sort_order ?? 9999,
      flag?.sort_order ?? 9999,
      (flag?.name || rbf.billing_flag_name || "").toLowerCase(),
    ];
  };
  return (a, b) => {
    const [ag, af, an] = rank(a);
    const [bg, bf, bn] = rank(b);
    if (ag !== bg) return ag - bg;
    if (af !== bf) return af - bf;
    return an < bn ? -1 : an > bn ? 1 : 0;
  };
}
