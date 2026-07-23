// Stable per-caregiver colour (BUILD 5).
//
// The schedulers used to keep a spreadsheet colour-coded per person so the same
// caregiver reads as the same colour everywhere on the board. This derives that
// colour deterministically from the immutable staff_id, so it is identical in
// every cell, every session, with no stored state.
//
// Contrast discipline: the identity colour is carried by a soft chip TINT (a
// low-alpha background fill) plus a matching coloured left border — NOT by
// recolouring the name text and NOT by a saturated fill. The chip's text stays
// on the theme foreground colour, so readability is unaffected in both light and
// dark mode. The tint is a low-alpha overlay, which sits acceptably over the
// card/muted background in either theme. (Earlier builds also carried a small
// solid identity dot; that was dropped so a single dot can denote issue severity
// alone — the tint now carries identity.)

// FNV-1a-ish string hash → unsigned 32-bit. Stable across runs (no Math.random).
function hashString(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Spread hues around the wheel with the golden-angle so adjacent ids don't land
// on near-identical colours. Nudge away from the muddy yellow-green band.
function hueFor(staffId) {
  const base = hashString(staffId) % 360;
  return Math.round((base * 137.508) % 360);
}

/**
 * Deterministic colour tokens for a caregiver.
 * @param {string} staffId
 * @returns {{ hue:number, swatch:string, border:string, tint:string }}
 *   swatch — solid mid colour (kept for callers that still show a swatch, e.g.
 *            the caregiver detail / available-staff panels)
 *   border — slightly lighter, for the chip's left edge
 *   tint   — soft low-alpha fill overlaid on the chip background (identity)
 */
export function getStaffColor(staffId) {
  if (!staffId) {
    // Unlinked / spreadsheet-only rows: neutral, no identity colour.
    return { hue: null, swatch: 'transparent', border: 'transparent', tint: 'transparent' };
  }
  const hue = hueFor(staffId);
  return {
    hue,
    swatch: `hsl(${hue} 55% 50%)`,
    border: `hsl(${hue} 55% 55%)`,
    // Soft enough that the theme foreground text stays readable over it in both
    // light and dark mode, present enough to read as "this person's colour" now
    // that the tint is the sole identity cue.
    tint: `hsl(${hue} 60% 50% / 0.16)`,
  };
}
