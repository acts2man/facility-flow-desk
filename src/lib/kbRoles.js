// Team Hub — role helpers.
//
// The KB reuses the app's EXISTING functional-role source of truth: the keys of
// ROLE_PERMISSIONS in permissions.js are the canonical role strings written to
// user_profile / functional_assignment and checked everywhere for gating. We do
// NOT invent a new role list — target_roles on kb_article store these exact
// strings, and the editor's role multi-select is sourced from here.

import { ROLE_PERMISSIONS, roleDisplayName } from "@/lib/permissions";

// Canonical, selectable role options for the article editor's "target roles"
// multi-select. Derived from the permission-role keys + the display-label helper
// so labels ("Accountant", "IT Department", …) stay in sync with the rest of the
// app automatically.
export const KB_ROLE_OPTIONS = Object.keys(ROLE_PERMISSIONS).map((value) => ({
  value,
  label: roleDisplayName(value),
}));

// Functional roles allowed to create/edit KB articles and see the acknowledgment
// roster. Executives, App Manager, and Home Director only. Enforced in the
// database by RLS (is_exec_or_home_director).
export const KB_ADMIN_ROLES = new Set([
  "executive_director",
  "app_manager",
  "home_director",
]);

/**
 * Whether the given functional role (primary or any additional role) may author
 * articles and view acknowledgment rosters.
 * @param {string|null|undefined} functionalRole
 * @param {string[]} [additionalRoles]
 * @returns {boolean}
 */
export function isKbAdmin(functionalRole, additionalRoles = []) {
  return [functionalRole, ...(additionalRoles || [])]
    .filter(Boolean)
    .some((r) => KB_ADMIN_ROLES.has(r));
}

/**
 * Slugify a title for use as a URL-safe article slug.
 * @param {string} title
 * @returns {string}
 */
export function slugifyTitle(title) {
  return (title || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "article";
}

// The standard SOP body scaffold the editor pre-fills for a brand-new article.
export const SOP_TEMPLATE =
  "## What this does (and does not do)\n\n## Steps\n\n## Who does what\n\n## Rules and edge cases\n";
