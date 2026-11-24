// Who may CHANGE app_config (the 26 settings that steer email sandboxing, billing guards, payout rules and task routing).
// Reading stays open to every signed-in user; writing is limited by public.can_write_app_config() in the database
// (migration 20261124134600_app_config_write_gate.sql). This is its client twin: it only decides what the screen offers,
// the database refuses anyone else regardless. appConfigWriteGate.test.js fails if the two role lists differ.

/** PRIMARY functional roles that may write app_config. additional_roles, tab_access and platform role do not count. */
export const APP_CONFIG_WRITE_ROLES = new Set(["executive_director", "app_manager"]);

/** @param {string|null|undefined} functionalRole the PRIMARY functional role */
export function canWriteAppConfig(functionalRole) {
  return APP_CONFIG_WRITE_ROLES.has(functionalRole);
}
