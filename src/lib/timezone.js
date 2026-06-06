// Global timezone for the application: America/Los_Angeles (Pacific Time)
export const APP_TIMEZONE = "America/Los_Angeles";

/**
 * Format a date/datetime string in Pacific Time.
 * @param {string|Date} value - ISO date string or Date object
 * @param {object} options - Intl.DateTimeFormat options
 * @returns {string}
 */
export function formatPT(value, options = {}) {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  if (isNaN(date)) return "—";
  return date.toLocaleDateString("en-US", { timeZone: APP_TIMEZONE, ...options });
}

/**
 * Format a datetime (date + time) in Pacific Time.
 */
export function formatDateTimePT(value) {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  if (isNaN(date)) return "—";
  return date.toLocaleString("en-US", {
    timeZone: APP_TIMEZONE,
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

/**
 * Format time only (e.g. "3:45 PM PT") in Pacific Time.
 */
export function formatTimePT(value) {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  if (isNaN(date)) return "—";
  return date.toLocaleTimeString("en-US", {
    timeZone: APP_TIMEZONE,
    hour: "numeric", minute: "2-digit", hour12: true,
  }) + " PT";
}

/**
 * Format a plain date string (YYYY-MM-DD) — no timezone conversion needed.
 * Use for shift_date, billing dates, etc. stored as date-only values.
 */
export function formatDateOnly(value) {
  if (!value) return "—";
  // Parse as local date to avoid UTC offset shifting the day
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  if (isNaN(date)) return "—";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Format a plain HH:MM string (e.g. "20:00") to 12-hour time (e.g. "8:00 PM").
 */
export function formatHHMM(value) {
  if (!value) return "—";
  const [h, m] = value.split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return value;
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 || 12;
  return `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
}

/**
 * Get current timestamp as ISO string (UTC, display in PT via formatDateTimePT).
 */
export function nowISO() {
  return new Date().toISOString();
}