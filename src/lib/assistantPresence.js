// Where the docked assistant sits on screen, and how that choice is remembered.
//
// Three states, deliberately not a boolean:
//   "bubble"  the first-visit invitation, floating at the bottom right
//   "open"    the conversation panel
//   "docked"  a thin tab on the right edge
//
// The rule that matters: dismissing is STICKY. Once someone has sent the
// assistant away - by X-ing the bubble or closing the panel - it never
// re-invites itself; it waits as the edge tab until they ask for it. Before
// this, `AskAILauncher` called open() in an unconditional effect, so touching
// the "Ask AI" tab once pinned the panel over every page in the CRM until the
// user closed it by hand (issue: "it shouldn't just pop up and stay").
//
// Pure module: no React, no browser APIs beyond the storage accessor that is
// passed in, so the rules are testable without a DOM.

export const BUBBLE = "bubble";
export const OPEN = "open";
export const DOCKED = "docked";

export const PRESENCE_STATES = [BUBBLE, OPEN, DOCKED];

export const STORAGE_KEY = "crm.assistant.presence.v1";

/** The state a brand-new visitor sees. */
export const INITIAL_PRESENCE = BUBBLE;

/**
 * What a stored value means on load.
 *
 * "open" is deliberately NOT restored as open: reloading a page should not
 * reinstate a panel over the screen. It restores as the edge tab, which is
 * one click away and covers nothing.
 */
export function presenceFromStored(raw) {
  if (raw === DOCKED || raw === OPEN) return DOCKED;
  if (raw === BUBBLE) return BUBBLE;
  return INITIAL_PRESENCE;
}

/**
 * The state transitions. `action` is one of:
 *   "open"      user clicked the bubble or the edge tab
 *   "close"     user closed the panel
 *   "dismiss"   user X-ed the bubble without opening it
 *
 * Both "close" and "dismiss" land on DOCKED rather than removing the
 * assistant: the user asked for it to "go away into something on the right
 * side of the screen where they can click it and it opens up again". Nothing
 * returns to BUBBLE, which is what makes the dismissal stick.
 */
export function nextPresence(current, action) {
  switch (action) {
    case "open":
      return OPEN;
    case "close":
    case "dismiss":
      return DOCKED;
    default:
      return current;
  }
}

/** Read the remembered state. Never throws: storage can be blocked or empty. */
export function loadPresence(storage) {
  try {
    return presenceFromStored(storage?.getItem(STORAGE_KEY));
  } catch {
    return INITIAL_PRESENCE;
  }
}

/** Remember the state. Never throws, and a failure is not worth reporting. */
export function savePresence(storage, presence) {
  try {
    storage?.setItem(STORAGE_KEY, presence);
    return true;
  } catch {
    return false;
  }
}
