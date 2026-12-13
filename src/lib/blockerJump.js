// Jump to the item (or person row) that is stopping Submit: scroll it to the middle of the screen and put the cursor on its
// first control. The item rows carry data-item-id; a person row carries data-row-key. Attributes are compared in code, never
// put into a selector, so an id with odd characters cannot break the lookup.
export function findBlockerTarget(root, blocker) {
  const doc = root || (typeof document !== "undefined" ? document : null);
  if (!doc || !blocker) return null;
  if (blocker.rowKey) {
    const row = Array.from(doc.querySelectorAll("[data-row-key]")).find((el) => el.getAttribute("data-row-key") === String(blocker.rowKey));
    if (row) return row;
  }
  return Array.from(doc.querySelectorAll("[data-item-id]")).find((el) => el.getAttribute("data-item-id") === String(blocker.item?.id)) || null;
}

/** Returns true when the target was on screen and was scrolled to. */
export function scrollToBlocker(root, blocker) {
  const el = findBlockerTarget(root, blocker);
  if (!el) return false;
  if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", behavior: "smooth" });
  const focusable = el.querySelector("textarea, input:not([type=hidden]), button, [tabindex]");
  if (focusable && typeof focusable.focus === "function") focusable.focus({ preventScroll: true });
  return true;
}
