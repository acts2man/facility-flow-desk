// Finance access — the pure logic behind the "Finance access" section on
// /user-management (src/components/admin/FinanceAccessSection.jsx).
//
// Two ways to have finance access:
//   STANDING   role='admin', or 'accounting' in the user's department(s).
//              Changed on the user record, not here.
//   TEMPORARY  an unrevoked finance_access_grant covering today. Expires on
//              its own; can be ended early by revoking it.
//
// Every rule here mirrors the database's own test, so the screen can't claim
// someone has access the database would deny (or the reverse):
//   - inactive users have no access at all, standing or granted;
//   - a grant covers starts_on..expires_on INCLUSIVE, against the Pacific
//     calendar date (all three are 'YYYY-MM-DD', which compares correctly as
//     plain strings — no Date objects, no timezone drift);
//   - a revoked grant is dead immediately, whatever its expiry says.

export const ACCOUNTING_DEPARTMENT = "accounting";

/** Best available human name for a user_profile row. */
export function personName(u) {
  if (!u) return "Unknown user";
  const full = `${u.first_name || ""} ${u.last_name || ""}`.trim();
  return u.display_name || full || u.email || "Unknown user";
}

/**
 * How this user has STANDING access: 'admin' | 'accounting' | null.
 * Reads both the legacy single `department` and the `departments` array,
 * exactly as the database does.
 */
export function standingKind(u) {
  if (!u) return null;
  if (u.role === "admin") return "admin";
  const departments = Array.isArray(u.departments) ? u.departments : [];
  if (u.department === ACCOUNTING_DEPARTMENT || departments.includes(ACCOUNTING_DEPARTMENT)) {
    return ACCOUNTING_DEPARTMENT;
  }
  return null;
}

/** True when this grant is live on `today` ('YYYY-MM-DD'). */
export function isActiveOnDate(grant, today) {
  if (!grant || grant.revoked_at) return false;
  return grant.starts_on <= today && grant.expires_on >= today;
}

/** Grants that are no longer live — revoked or past their expiry. */
export function pastGrantsOf(grants, today) {
  return (grants || []).filter((g) => !isActiveOnDate(g, today));
}

// A user counts as active unless explicitly flagged otherwise. list_all_users
// coalesces is_active to true, so `undefined` only shows up in tests/fixtures.
const isActiveUser = (u) => u && u.is_active !== false;

/**
 * One row per person who has finance access RIGHT NOW.
 *
 * Standing access wins over a grant, so someone who is both shows once, as
 * standing (and is not revocable here). Overlapping grants for one person
 * collapse into a single row carrying every grant id: revoking one of two
 * would leave the access in place, so revoke acts on the whole set.
 *
 * @returns {Array<{key,user,kind,how,expiresOn,revocable,grantIds}>}
 */
export function buildActiveAccessRows({ users = [], grants = [], today }) {
  const usersById = new Map(users.map((u) => [u.id, u]));

  const standing = users
    .filter(isActiveUser)
    .map((user) => ({ user, kind: standingKind(user) }))
    .filter((r) => r.kind)
    .map((r) => ({
      key: `standing-${r.user.id}`,
      user: r.user,
      kind: r.kind,
      how: r.kind === "admin" ? "Standing (admin)" : "Standing (accounting)",
      expiresOn: null,
      revocable: false,
      grantIds: [],
    }));

  const standingIds = new Set(standing.map((r) => r.user.id));

  const byUser = new Map();
  for (const g of grants) {
    if (!isActiveOnDate(g, today)) continue;
    const user = usersById.get(g.user_id);
    if (!isActiveUser(user)) continue;
    if (standingIds.has(g.user_id)) continue;
    const existing = byUser.get(g.user_id);
    if (existing) {
      existing.grantIds.push(g.id);
      if (g.expires_on > existing.expiresOn) existing.expiresOn = g.expires_on;
    } else {
      byUser.set(g.user_id, { user, expiresOn: g.expires_on, grantIds: [g.id] });
    }
  }

  const temporary = Array.from(byUser.values()).map((r) => ({
    key: `grant-${r.user.id}`,
    user: r.user,
    kind: "temporary",
    expiresOn: r.expiresOn,
    revocable: true,
    grantIds: r.grantIds,
  }));

  const byName = (a, b) => personName(a.user).localeCompare(personName(b.user));
  return [...standing.sort(byName), ...temporary.sort(byName)];
}

/**
 * Everyone who could receive a grant: active, without standing access.
 * Someone who already holds a live grant stays selectable — the dialog flags
 * them with the date they are already covered through.
 *
 * @returns {Array<{user, alreadyUntil: string|null}>}
 */
export function buildGrantCandidates({ users = [], grants = [], today }) {
  const alreadyUntilByUser = new Map();
  for (const g of grants) {
    if (!isActiveOnDate(g, today)) continue;
    const current = alreadyUntilByUser.get(g.user_id);
    if (!current || g.expires_on > current) alreadyUntilByUser.set(g.user_id, g.expires_on);
  }

  return users
    .filter((u) => isActiveUser(u) && !standingKind(u))
    .map((user) => ({ user, alreadyUntil: alreadyUntilByUser.get(user.id) || null }))
    .sort((a, b) => personName(a.user).localeCompare(personName(b.user)));
}
