/**
 * Department color system used across the Communications UI.
 * Applied to: nav department dots, avatar backgrounds when associated with a
 * department, badge pills on conversation rows, and active-row left borders.
 */

export const DEPARTMENT_COLORS = {
  placement:         { bg: "#5DCAA5", text: "#04342C", label: "Placement" },
  accounting:        { bg: "#C0DD97", text: "#173404", label: "Accounting" },
  resident_services: { bg: "#F0997B", text: "#4A1B0C", label: "Resident Services" },
  billing:           { bg: "#FAC775", text: "#412402", label: "Billing" },
  admin:             { bg: "#AFA9EC", text: "#26215C", label: "Admin" },
};

const DEFAULT = { bg: "#E5E7EB", text: "#374151", label: "General" };

// Per-department → scoped comms ring CSS-variable name. The ring tint adapts
// per mode (dark/light) because these vars are redefined under .comms-dark /
// .comms-light. Presentation only — used for avatar rings in the comms UI.
export const DEPARTMENT_RING_VARS = {
  placement:         "--comms-dept-emerald",
  accounting:        "--comms-dept-cyan",
  resident_services: "--comms-dept-rose",
  billing:           "--comms-dept-amber",
  admin:             "--comms-dept-violet",
};

export function getDepartmentRingVar(key) {
  return DEPARTMENT_RING_VARS[key] || null;
}

/**
 * Soft, mode-adaptive department ring as a box-shadow string (gap ring over the
 * card surface, tinted to --comms-ring-alpha). Returns undefined when there is
 * no department, so callers can spread it conditionally.
 */
export function deptRingShadow(key) {
  const v = getDepartmentRingVar(key);
  if (!v) return undefined;
  return `0 0 0 1.5px hsl(var(--card)), 0 0 0 3px color-mix(in srgb, var(${v}) calc(var(--comms-ring-alpha) * 100%), transparent)`;
}

export function getDepartmentColor(key) {
  if (!key) return DEFAULT;
  return DEPARTMENT_COLORS[key] || DEFAULT;
}

export function getDepartmentLabel(key) {
  return DEPARTMENT_COLORS[key]?.label || (key ? key.replace(/_/g, " ") : "General");
}

/**
 * Pick a deterministic department color for a non-department string (avatar fallback).
 * Keeps colors visually consistent for the same string between renders.
 */
export function pickDepartmentColorForString(str = "") {
  const keys = Object.keys(DEPARTMENT_COLORS);
  let n = 0;
  for (const c of str) n += c.charCodeAt(0);
  return DEPARTMENT_COLORS[keys[n % keys.length]];
}
