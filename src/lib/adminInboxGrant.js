// Named Admin-team-inbox members (owner request 2026-12-23). The list lives in the database
// (public.admin_inbox_member, changed only by a migration); the signed-in login's own answer comes from
// public.my_admin_inbox_access(). Mirrored here as a process-wide flag set by AuthContext in render, like
// dualRoles.js. "View as" another person clears it. Imports nothing (threadAccess.js imports it; the cycle lint).
let _member = false;

export function setAdminInboxMember(v) {
  _member = v === true;
}

export function isAdminInboxMember() {
  return _member;
}
