// Per-LLC letterhead styling for the Letterhead / Letter generator
// (src/components/documents/LetterheadLetterGenerator.jsx).
//
// ADDING AN LLC IS ONE ENTRY IN LETTERHEAD_STYLES — no component change. Each
// entry is pure data: the Google Font families to load, which layout arrangement
// the letterhead block uses, how the address is broken up, where the rules sit,
// and a scoped CSS string. The generator renders the arrangement and injects the
// CSS; it knows nothing about any individual LLC.
//
// Any llc_id not in the map falls back to LLC-0007's treatment (FALLBACK_LLC_ID)
// so a newly-created LLC still prints a correct, presentable letter on day one.
//
// WHAT NEVER APPEARS ON A LETTER (per the spec for this document):
//   phone · email · website · logo · license number · LLC legal name ·
//   home_number or any "#NN" prefix
// The letterhead is exactly two lines: home display name, then home address.

/** Body copy is deliberately IDENTICAL across every style — the personality
 *  lives in the letterhead block, never in the letter text. Georgia is a system
 *  font: it needs no network fetch and prints predictably on every machine. */
export const LETTER_BODY_FONT = 'Georgia, "Times New Roman", Times, serif';

export const FALLBACK_LLC_ID = "LLC-0007";

const GREY = "#6b7280";
const INK = "#111111";

/**
 * Letterhead arrangements. The generator switches on `layout`:
 *   centered | left | right — name and address share one alignment
 *   split                   — name left, address right, on one row
 *   bar                     — left-aligned behind a vertical accent bar
 *
 * Rule slots (each optional, value is a CSS class suffix):
 *   above — before the name
 *   mid   — between name and address
 *   below — after the address
 *
 * Address modes:
 *   one     — the address string, verbatim, on one line
 *   stacked — street on line 1, city/state/zip on line 2
 *   middot  — "Street · City, State ZIP" on one line
 */
export const LETTERHEAD_STYLES = {
  "LLC-0001": {
    name: "Abounding Peace",
    fonts: ["EB+Garamond:ital,wght@0,400;0,600;1,400"],
    layout: "centered",
    address: "one",
    dateAlign: "right",
    rules: { mid: "double" },
    css: `
      .lh-name {
        font-family: "EB Garamond", Garamond, Georgia, serif;
        font-size: 26px; font-variant: small-caps; letter-spacing: .16em;
        font-weight: 600; color: ${INK}; line-height: 1.2;
      }
      .lh-address {
        font-family: "EB Garamond", Garamond, Georgia, serif;
        font-style: italic; font-size: 11px; color: ${INK};
      }
    `,
  },

  "LLC-0002": {
    name: "Abundant Peace",
    fonts: ["Montserrat:wght@400;700"],
    layout: "left",
    address: "one",
    dateAlign: "right",
    rules: { below: "solid2" },
    css: `
      .lh-name {
        font-family: "Montserrat", "Helvetica Neue", Arial, sans-serif;
        font-size: 22px; font-weight: 700; text-transform: uppercase;
        letter-spacing: -.01em; color: ${INK}; line-height: 1.15;
      }
      .lh-address {
        font-family: "Montserrat", "Helvetica Neue", Arial, sans-serif;
        font-size: 10px; text-transform: uppercase; letter-spacing: .06em;
        color: ${GREY}; margin-top: 4px;
      }
    `,
  },

  "LLC-0003": {
    name: "Golden Heritage",
    fonts: ["Playfair+Display:wght@700", "Source+Sans+3:wght@400"],
    layout: "split",
    address: "stacked",
    dateAlign: "right",
    rules: { below: "hairline" },
    css: `
      .lh-name {
        font-family: "Playfair Display", Georgia, serif;
        font-size: 24px; font-weight: 700; color: ${INK}; line-height: 1.2;
      }
      .lh-address {
        font-family: "Source Sans 3", "Segoe UI", Arial, sans-serif;
        font-size: 10px; color: ${INK}; line-height: 1.5;
      }
    `,
  },

  "LLC-0004": {
    name: "Golden Legacy",
    fonts: ["Cormorant+Garamond:wght@600", "Lato:wght@400"],
    layout: "centered",
    address: "one",
    dateAlign: "center",
    rules: {},
    css: `
      .lh-head { padding-bottom: 26px; }   /* whitespace carries the separation */
      .lh-name {
        font-family: "Cormorant Garamond", Garamond, Georgia, serif;
        font-size: 30px; font-weight: 600; letter-spacing: .12em;
        color: ${INK}; line-height: 1.2;
      }
      .lh-address {
        font-family: "Lato", "Helvetica Neue", Arial, sans-serif;
        font-size: 9px; text-transform: uppercase; letter-spacing: .22em;
        color: ${INK}; margin-top: 10px;
      }
    `,
  },

  "LLC-0005": {
    name: "Golden Residence",
    fonts: ["Lora:ital,wght@0,400;0,700;1,400"],
    layout: "bar",
    address: "one",
    dateAlign: "right",
    rules: {},
    barColor: "#B8860B",
    css: `
      .lh-name {
        font-family: "Lora", Georgia, serif;
        font-size: 22px; font-weight: 700; color: ${INK}; line-height: 1.25;
      }
      .lh-address {
        font-family: "Lora", Georgia, serif;
        font-style: italic; font-size: 11px; color: ${INK}; margin-top: 3px;
      }
    `,
  },

  "LLC-0006": {
    name: "Legacy Lane",
    fonts: ["Libre+Baskerville:wght@400;700"],
    layout: "right",
    address: "one",
    dateAlign: "left",
    rules: {},
    css: `
      /* Rule sits under the NAME only and matches its width — an inline-block
         name with a bottom border, not a full-width <hr>. */
      .lh-name {
        font-family: "Libre Baskerville", Georgia, serif;
        font-size: 21px; font-weight: 700; color: ${INK}; line-height: 1.3;
        display: inline-block; border-bottom: 1px solid ${INK}; padding-bottom: 5px;
      }
      .lh-address {
        font-family: "Libre Baskerville", Georgia, serif;
        font-size: 10px; font-variant: small-caps; letter-spacing: .05em;
        color: ${INK}; margin-top: 6px;
      }
    `,
  },

  "LLC-0007": {
    name: "Legacy Senior Care",
    fonts: ["Merriweather:wght@400"],
    layout: "centered",
    address: "middot",
    dateAlign: "right",
    rules: { above: "hairline", below: "hairline" },
    css: `
      .lh-name {
        font-family: "Merriweather", Georgia, serif;
        font-size: 22px; font-weight: 400; color: ${INK}; line-height: 1.3;
      }
      .lh-address {
        font-family: "Merriweather", Georgia, serif;
        font-size: 10px; color: ${INK}; margin-top: 5px;
      }
    `,
  },

  "LLC-0008": {
    name: "Love and Serenity",
    fonts: ["Raleway:wght@300;400"],
    layout: "left",
    address: "one",
    dateAlign: "right",
    rules: {},
    css: `
      .lh-head { padding-bottom: 30px; }   /* no rule at all — airy by design */
      .lh-name {
        font-family: "Raleway", "Helvetica Neue", Arial, sans-serif;
        font-size: 28px; font-weight: 300; letter-spacing: .22em;
        color: ${INK}; line-height: 1.25;
      }
      .lh-address {
        font-family: "Raleway", "Helvetica Neue", Arial, sans-serif;
        font-size: 9px; font-weight: 400; text-transform: uppercase;
        letter-spacing: .18em; color: ${GREY}; margin-top: 12px;
      }
    `,
  },

  "LLC-0009": {
    name: "Loving Legacy",
    fonts: ["Crimson+Text:ital,wght@0,600;1,600"],
    layout: "centered",
    address: "one",
    dateAlign: "center",
    rules: { mid: "ornament" },
    css: `
      .lh-name {
        font-family: "Crimson Text", Georgia, serif;
        font-size: 26px; font-weight: 600; font-style: italic;
        color: ${INK}; line-height: 1.25;
      }
      .lh-address {
        font-family: "Crimson Text", Georgia, serif;
        font-size: 11px; font-variant: small-caps; letter-spacing: .07em;
        color: ${INK};
      }
    `,
  },

  "LLC-0010": {
    name: "Sacramento Senior Living",
    fonts: ["Work+Sans:wght@400;700"],
    layout: "left",
    address: "one",
    dateAlign: "right",
    rules: { below: "bar4" },
    css: `
      .lh-name {
        font-family: "Work Sans", "Helvetica Neue", Arial, sans-serif;
        font-size: 20px; font-weight: 700; text-transform: uppercase;
        letter-spacing: .04em; color: ${INK}; line-height: 1.2;
      }
      .lh-address {
        font-family: "Work Sans", "Helvetica Neue", Arial, sans-serif;
        font-size: 10px; font-weight: 400; color: ${INK}; margin-top: 4px;
      }
      .lh-rule-bar4 { border-top: 4px solid #334155; margin-top: 8px; }
    `,
  },

  "LLC-0011": {
    name: "Villa Natomas",
    fonts: ["Cinzel:wght@600", "Lato:wght@400"],
    layout: "centered",
    address: "one",
    dateAlign: "right",
    rules: { below: "hairline" },
    css: `
      .lh-name {
        font-family: "Cinzel", "Trajan Pro", Georgia, serif;
        font-size: 24px; font-weight: 600; color: ${INK}; line-height: 1.3;
      }
      .lh-address {
        font-family: "Lato", "Helvetica Neue", Arial, sans-serif;
        font-size: 9px; text-transform: uppercase; letter-spacing: .2em;
        color: ${INK}; margin-top: 8px;
      }
    `,
  },

  "LLC-0012": {
    name: "Vita Bella",
    fonts: ["Playfair+Display:ital,wght@1,700", "Lato:wght@400"],
    layout: "split",
    address: "stacked",
    dateAlign: "left",
    rules: { below: "double-hairline" },
    css: `
      .lh-name {
        font-family: "Playfair Display", Georgia, serif;
        font-size: 25px; font-weight: 700; font-style: italic;
        color: ${INK}; line-height: 1.2;
      }
      .lh-address {
        font-family: "Lato", "Helvetica Neue", Arial, sans-serif;
        font-size: 10px; color: ${INK}; line-height: 1.5;
      }
    `,
  },
};

/**
 * The style for a facility's llc_id, falling back to LLC-0007's treatment for
 * any LLC not in the map (including a null/unknown llc_id).
 */
export function getLetterheadStyle(llcId) {
  return LETTERHEAD_STYLES[llcId] || LETTERHEAD_STYLES[FALLBACK_LLC_ID];
}

/**
 * Google Fonts stylesheet URL for one style's families, or null when a style
 * needs no webfont. Families are requested in a single round trip.
 */
export function fontHrefForStyle(style) {
  const families = style?.fonts || [];
  if (!families.length) return null;
  return `https://fonts.googleapis.com/css2?${families.map(f => `family=${f}`).join("&")}&display=swap`;
}

/**
 * Home name as it prints. `display_name` wins over `name` (both may be blank),
 * and a leading "#NN " home-number prefix is stripped defensively — the prefix
 * is an internal UI label and must never reach a letter (CLAUDE.md §3.8), even
 * if a home_number ever leaks into the name column.
 */
export function letterheadHomeName(facility) {
  const raw = (facility?.display_name || "").trim() || (facility?.name || "").trim();
  return raw.replace(/^#\d+\s*/, "").trim();
}

/**
 * Break a single-line address into street and locality for the stacked and
 * middot address modes. Splits on the FIRST comma: everything before it is the
 * street, everything after is "City, State ZIP". An address with no comma has
 * no locality — callers render the street alone rather than an empty line.
 */
export function splitAddress(address) {
  const raw = String(address ?? "").trim();
  if (!raw) return { street: "", locality: "" };
  const i = raw.indexOf(",");
  if (i === -1) return { street: raw, locality: "" };
  return { street: raw.slice(0, i).trim(), locality: raw.slice(i + 1).trim() };
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Format a plain calendar date ("YYYY-MM-DD") as "Month D, YYYY" for the letter
 * date line. Reads the literal Y-M-D parts — never constructs a Date, which
 * would parse the value as UTC midnight and render the previous day for a
 * Pacific reader (CLAUDE.md §3.10). Callers pass todayLA().
 */
export function formatLetterDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? "").trim());
  if (!m) return "";
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}
