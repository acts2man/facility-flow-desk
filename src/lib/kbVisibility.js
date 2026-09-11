// Mirrors Team Hub RLS in Supabase. Keep both in sync.
//
// Visibility model (see the CHANGES brief and the kb_category /
// kb_article schema):
//   • kb_category.visible_roles (text[]) — empty means everyone; otherwise only
//     users holding one of those roles (primary or additional functional role)
//     may see the category, its child boxes, and its articles.
//   • A box (kb_category.parent_id set) is visible only if its parent is visible
//     too.
//   • kb_article.target_roles (text[]) — empty means everyone (who can see the
//     category); otherwise only those roles. An article is visible only if its
//     category (and that category's parent) is visible AND its own target_roles
//     allow it.
//   • isKbAdmin (Executives, App Manager, Home Director) always sees everything.
//
// The database enforces the same rule by real login; these helpers reproduce it
// on the client against the EFFECTIVE ("Viewing as") identity so impersonation
// shows what that person really sees.

// True when the two role arrays share at least one role.
function overlaps(a, b) {
  return a.some((r) => b.includes(r));
}

// A single category's own visible_roles gate (ignores the parent). Empty =
// everyone; otherwise the viewer must hold one of the listed roles.
function categoryRolesAllow(category, myRoles) {
  const vr = Array.isArray(category?.visible_roles) ? category.visible_roles : [];
  return vr.length === 0 || overlaps(vr, myRoles);
}

/**
 * The viewer's functional roles (primary + additional), as the visibility rules
 * match against them.
 * @param {{functionalRole?: string|null, additionalRoles?: string[]}} identity
 * @returns {string[]}
 */
export function myKbRoles({ functionalRole, additionalRoles } = {}) {
  return [functionalRole, ...(additionalRoles || [])].filter(Boolean);
}

/**
 * Every category an article lives in: its primary category_id plus every id in
 * also_in_category_ids, deduped, with nulls removed. An article filed nowhere
 * returns [].
 * @param {object} article  kb_article row
 * @returns {string[]}
 */
export function articleLocations(article) {
  const also = Array.isArray(article?.also_in_category_ids) ? article.also_in_category_ids : [];
  return [...new Set([article?.category_id, ...also].filter(Boolean))];
}

/**
 * Whether the viewer may see a category (top-level card or box).
 * Admins see everything. Otherwise the category AND its parent (if it is a box)
 * must each have empty visible_roles or overlap the viewer's roles.
 *
 * @param {object} category                 kb_category row
 * @param {Object<string,object>} categoriesById  id -> kb_category
 * @param {string[]} myRoles                 viewer's roles (see myKbRoles)
 * @param {boolean} isAdmin                  isKbAdmin(effective identity)
 * @returns {boolean}
 */
export function canSeeCategory(category, categoriesById, myRoles, isAdmin) {
  if (isAdmin) return true;
  if (!category) return false;
  if (!categoryRolesAllow(category, myRoles)) return false;
  if (category.parent_id) {
    const parent = categoriesById?.[category.parent_id];
    // A box whose parent is missing (filtered out by RLS, or deleted) is not
    // reachable for a non-admin.
    if (!parent) return false;
    if (!categoryRolesAllow(parent, myRoles)) return false;
  }
  return true;
}

/**
 * Whether the viewer may see an article.
 * Admins see everything. Otherwise the article must be published AND its
 * category (and that category's parent) must be visible AND its own target_roles
 * must be empty or overlap the viewer's roles.
 *
 * An article can live in several categories (see articleLocations). It clears
 * the category gate if AT LEAST ONE of its locations passes canSeeCategory. An
 * article with no category at all is treated as unrestricted at the category
 * level (subject only to its target_roles).
 *
 * @param {object} article                  kb_article row
 * @param {Object<string,object>} categoriesById  id -> kb_category
 * @param {string[]} myRoles                 viewer's roles (see myKbRoles)
 * @param {boolean} isAdmin                  isKbAdmin(effective identity)
 * @returns {boolean}
 */
export function canSeeArticle(article, categoriesById, myRoles, isAdmin) {
  if (isAdmin) return true;
  if (!article || article.status !== "published") return false;
  const locations = articleLocations(article);
  if (locations.length > 0) {
    // Visible if any single location is visible; a location whose category isn't
    // loaded (RLS-filtered / deleted) simply doesn't count toward that.
    const anyVisible = locations.some((id) => {
      const cat = categoriesById?.[id];
      return !!cat && canSeeCategory(cat, categoriesById, myRoles, isAdmin);
    });
    if (!anyVisible) return false;
  }
  const targets = Array.isArray(article.target_roles) ? article.target_roles : [];
  if (targets.length > 0 && !overlaps(targets, myRoles)) return false;
  return true;
}
