// Remembers, per signed-in user, whether the New Email window is expanded.
// Browser storage only (a per-viewer convenience); every access is guarded
// because storage can be blocked or throw (private window, site data off).

const KEY_PREFIX = "compose-window-expanded:";

function keyFor(userId) {
  return `${KEY_PREFIX}${userId || "anonymous"}`;
}

export function readComposeExpanded(userId, storage = globalThis.localStorage) {
  try {
    return storage?.getItem(keyFor(userId)) === "1";
  } catch {
    return false;
  }
}

export function writeComposeExpanded(userId, expanded, storage = globalThis.localStorage) {
  try {
    if (expanded) storage?.setItem(keyFor(userId), "1");
    else storage?.removeItem(keyFor(userId));
  } catch {
    /* storage unavailable: the choice just won't be remembered */
  }
}
