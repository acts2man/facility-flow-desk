// Remembers, per signed-in user and per browser, whether the Communications
// contact-details panel is open. Display preference only; storage can be
// missing or throw (private window, blocked site data), so every access is
// wrapped and the default is "open".

const PREFIX = "comms_contact_panel_open:";

export function contactPanelKey(userId) {
  return userId ? `${PREFIX}${userId}` : null;
}

export function readContactPanelOpen(userId, storage = globalThis.localStorage) {
  const key = contactPanelKey(userId);
  if (!key) return true;
  try {
    return storage?.getItem(key) !== "0";
  } catch {
    return true;
  }
}

export function writeContactPanelOpen(userId, open, storage = globalThis.localStorage) {
  const key = contactPanelKey(userId);
  if (!key) return;
  try {
    storage?.setItem(key, open ? "1" : "0");
  } catch {
    /* storage unavailable: the choice just won't be remembered */
  }
}
