// Links (/links) — role helpers and grouping for the external_link directory.
//
// The page reuses the app's EXISTING functional-role source of truth: the keys
// of ROLE_PERMISSIONS in permissions.js are the canonical role strings written
// to functional_assignment.assigned_role and checked everywhere for gating. We
// do NOT invent a new role list — external_link.allowed_roles stores these exact
// strings, and the editor's role multi-select is sourced from here. Same shape
// as kbRoles.js does it for the Team Hub.

import { ROLE_PERMISSIONS, roleDisplayName } from "@/lib/permissions";

// Canonical, selectable role options for the link editor's "who can see this"
// multi-select. Derived from the permission-role keys + the display-label helper
// so labels ("Accountant", "Team Lead", "IT Department", …) stay in sync with
// the rest of the app automatically.
export const LINK_ROLE_OPTIONS = Object.keys(ROLE_PERMISSIONS).map((value) => ({
  value,
  label: roleDisplayName(value),
}));

// Functional roles allowed to add / edit / deactivate links.
//
// This set MUST stay byte-for-byte the same as the role list inside the
// database's _can_manage_external_link() (see
// supabase/migrations/20260826120000_external_link_role_gated.sql). RLS is the
// real gate; this set only decides whether the UI offers the controls, and a
// mismatch would mean a button that always fails on save.
export const LINK_ADMIN_ROLES = new Set([
  "executive_director",
  "app_manager",
]);

/**
 * Whether the current seat may add / edit / deactivate links.
 *
 * Deliberately keyed on the PRIMARY functional role only — additional_roles are
 * NOT consulted, because the database gate reads normalize_role(assigned_role)
 * and nothing else. Widening this client-side would show an "Add link" button
 * whose save RLS rejects.
 *
 * @param {string|null|undefined} functionalRole
 * @returns {boolean}
 */
export function isLinkAdmin(functionalRole) {
  return LINK_ADMIN_ROLES.has(functionalRole);
}

// Heading used for links saved without a category.
export const UNCATEGORIZED = "Uncategorized";

/**
 * Group links into { category, links[] } sections, categories A→Z with the
 * uncategorized bucket last, and links sorted by title inside each section.
 *
 * @param {Array<object>} links  external_link rows
 * @returns {Array<{category: string, links: Array<object>}>}
 */
export function groupLinksByCategory(links) {
  const buckets = new Map();
  (links || []).forEach((link) => {
    const key = (link.category || "").trim() || UNCATEGORIZED;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(link);
  });
  return [...buckets.entries()]
    .sort(([a], [b]) => {
      if (a === UNCATEGORIZED) return 1;
      if (b === UNCATEGORIZED) return -1;
      return a.localeCompare(b);
    })
    .map(([category, rows]) => ({
      category,
      links: rows.slice().sort((a, b) => (a.title || "").localeCompare(b.title || "")),
    }));
}

/**
 * Normalize a pasted URL for storage: trim it, and add https:// when the author
 * pasted a bare host (docs.google.com/...). Returns "" for empty input.
 *
 * @param {string} url
 * @returns {string}
 */
export function normalizeUrl(url) {
  const trimmed = (url || "").trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/**
 * Whether a stored URL is safe to hand to an <a href>. Only http(s) — this is
 * what stops a saved `javascript:` URL from becoming a click-to-run script for
 * every reader of the page.
 *
 * @param {string} url
 * @returns {boolean}
 */
export function isSafeHttpUrl(url) {
  try {
    const parsed = new URL(normalizeUrl(url));
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Host shown under a link title ("docs.google.com"), or "" if unparseable.
 *
 * @param {string} url
 * @returns {string}
 */
export function linkHost(url) {
  try {
    return new URL(normalizeUrl(url)).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
