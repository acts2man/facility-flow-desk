// Per-LLC letterhead treatments for the Letterhead / Letter generator
// (src/components/documents/LetterheadGenerator.jsx).
//
// ── Contract (this document leaves the building) ────────────────────────────
//  • The letterhead renders the home NAME and the home ADDRESS. Nothing else.
//    No phone, no email, no website, no RCFE license number, no logo, no LLC
//    legal name, no home number and no "#NN" prefix (CLAUDE.md §3.8).
//  • Style is chosen by the facility's llc_id. Adding a new LLC is ONE entry in
//    LETTERHEAD_STYLES — never a code change in the component. Any llc_id with
//    no entry falls back to LLC-0007's treatment (FALLBACK_LLC_ID).
//  • Ink stays black/near-black everywhere except the two deliberate accents
//    (LLC-0005's gold bar, LLC-0010's slate bottom bar), so the letter prints
//    cleanly on a mono printer.
//  • The personality lives in the letterhead block only. Body copy uses the one
//    shared, highly readable stack (BODY_FONT) in every style.

// Font stacks. Each web font carries a real fallback so a blocked/slow Google
// Fonts request degrades to a sane local face instead of a default UI font.
const SERIF = 'Georgia, "Times New Roman", serif';
const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';

const EB_GARAMOND = `"EB Garamond", ${SERIF}`;
const MONTSERRAT = `"Montserrat", ${SANS}`;
const PLAYFAIR = `"Playfair Display", ${SERIF}`;
const SOURCE_SANS = `"Source Sans 3", ${SANS}`;
const CORMORANT = `"Cormorant Garamond", ${SERIF}`;
const LATO = `"Lato", ${SANS}`;
const LORA = `"Lora", ${SERIF}`;
const LIBRE_BASKERVILLE = `"Libre Baskerville", ${SERIF}`;
const MERRIWEATHER = `"Merriweather", ${SERIF}`;
const RALEWAY = `"Raleway", ${SANS}`;
const CRIMSON = `"Crimson Text", ${SERIF}`;
const WORK_SANS = `"Work Sans", ${SANS}`;
const CINZEL = `"Cinzel", ${SERIF}`;

/** Shared body stack — the letter copy is identical in every style. */
export const BODY_FONT = SOURCE_SANS;

const INK = "#111111";
const MUTED_INK = "#6b7280";
const GOLD = "#B8860B";
const SLATE = "#334155";

/**
 * Single Google Fonts request covering every family used below. Injected by the
 * generator on mount (rather than in index.html) so the rest of the app pays
 * nothing for fonts only this one page uses.
 */
export const LETTERHEAD_FONTS_HREF =
  "https://fonts.googleapis.com/css2" +
  "?family=Cinzel:wght@600" +
  "&family=Cormorant+Garamond:wght@600" +
  "&family=Crimson+Text:ital,wght@1,600" +
  "&family=EB+Garamond:wght@400;500" +
  "&family=Lato:wght@400;700" +
  "&family=Libre+Baskerville:wght@700" +
  "&family=Lora:ital,wght@0,700;1,400" +
  "&family=Merriweather:wght@400" +
  "&family=Montserrat:wght@700" +
  "&family=Playfair+Display:ital,wght@0,700;1,700" +
  "&family=Raleway:wght@300" +
  "&family=Source+Sans+3:wght@400;600" +
  "&family=Work+Sans:wght@400;700" +
  "&display=swap";

/** llc_id used when a facility's LLC has no entry in LETTERHEAD_STYLES. */
export const FALLBACK_LLC_ID = "LLC-0007";

/**
 * Letterhead treatments keyed by llc_id.
 *
 * Recognised keys per entry:
 *   llc              — brand name, documentation only; never rendered.
 *   layout           — "stacked" (name over address) | "split" (name L / addr R)
 *   align            — "left" | "center" | "right"   (stacked layouts only)
 *   dateAlign        — "left" | "center" | "right"
 *   addressFormat    — "single"  : the address exactly as stored, one line
 *                      "twoLine" : street / city-state-zip on two lines
 *                      "middot"  : "Street · City, State ZIP" on one line
 *   block/name/address — inline style objects
 *   ruleAboveName, ruleBelowName, ruleBelowAddress, ruleBelowBlock
 *                    — { kind?: "single"|"double", thickness?, color?, gap?, style? }
 *   underlineName    — { thickness?, color?, gap? } draws a rule the WIDTH OF
 *                      THE NAME (not the page) directly under it
 *   ornamentBelowName — { width?, thickness?, color?, gap? } short centered hairline
 */
export const LETTERHEAD_STYLES = {
  // Centred, small-caps Garamond under a thin double rule.
  "LLC-0001": {
    llc: "Abounding Peace",
    layout: "stacked",
    align: "center",
    dateAlign: "right",
    block: { marginBottom: "30px" },
    name: {
      fontFamily: EB_GARAMOND,
      fontSize: "26px",
      fontWeight: 500,
      fontVariant: "small-caps",
      letterSpacing: "0.16em",
      lineHeight: 1.15,
      color: INK,
    },
    ruleBelowName: { kind: "double", thickness: 1, gap: 3, style: { marginTop: "9px" } },
    addressFormat: "single",
    address: {
      fontFamily: EB_GARAMOND,
      fontSize: "11px",
      fontStyle: "italic",
      color: INK,
      lineHeight: 1.5,
      marginTop: "8px",
    },
  },

  // Hard-left modern sans under a single heavy rule.
  "LLC-0002": {
    llc: "Abundant Peace",
    layout: "stacked",
    align: "left",
    dateAlign: "right",
    block: { marginBottom: "30px" },
    name: {
      fontFamily: MONTSERRAT,
      fontSize: "22px",
      fontWeight: 700,
      textTransform: "uppercase",
      letterSpacing: "-0.015em",
      lineHeight: 1.15,
      color: INK,
    },
    addressFormat: "single",
    address: {
      fontFamily: MONTSERRAT,
      fontSize: "10px",
      fontWeight: 400,
      textTransform: "uppercase",
      letterSpacing: "0.06em",
      color: MUTED_INK,
      lineHeight: 1.5,
      marginTop: "7px",
    },
    ruleBelowBlock: { kind: "single", thickness: 2, style: { marginTop: "10px" } },
  },

  // Split row: display serif name left, small sans address right.
  "LLC-0003": {
    llc: "Golden Heritage",
    layout: "split",
    dateAlign: "right",
    block: { marginBottom: "30px" },
    name: {
      fontFamily: PLAYFAIR,
      fontSize: "24px",
      fontWeight: 700,
      lineHeight: 1.15,
      color: INK,
    },
    addressFormat: "twoLine",
    address: {
      fontFamily: SOURCE_SANS,
      fontSize: "10px",
      color: INK,
      lineHeight: 1.5,
      textAlign: "right",
    },
    ruleBelowBlock: { kind: "single", thickness: 1, style: { marginTop: "10px" } },
  },

  // Centred, airy, rule-free — whitespace does the separating.
  "LLC-0004": {
    llc: "Golden Legacy",
    layout: "stacked",
    align: "center",
    dateAlign: "center",
    block: { marginBottom: "52px" },
    name: {
      fontFamily: CORMORANT,
      fontSize: "30px",
      fontWeight: 600,
      letterSpacing: "0.1em",
      lineHeight: 1.15,
      color: INK,
    },
    addressFormat: "single",
    address: {
      fontFamily: LATO,
      fontSize: "9px",
      textTransform: "uppercase",
      letterSpacing: "0.25em",
      color: INK,
      lineHeight: 1.6,
      marginTop: "14px",
    },
  },

  // Left gold accent bar running the height of the block.
  "LLC-0005": {
    llc: "Golden Residence",
    layout: "stacked",
    align: "left",
    dateAlign: "right",
    block: { marginBottom: "30px", borderLeft: `5px solid ${GOLD}`, paddingLeft: "16px" },
    name: {
      fontFamily: LORA,
      fontSize: "22px",
      fontWeight: 700,
      lineHeight: 1.2,
      color: INK,
    },
    addressFormat: "single",
    address: {
      fontFamily: LORA,
      fontSize: "11px",
      fontStyle: "italic",
      color: INK,
      lineHeight: 1.5,
      marginTop: "6px",
    },
  },

  // Right-aligned block; the rule matches the NAME's width, not the page's.
  "LLC-0006": {
    llc: "Legacy Lane",
    layout: "stacked",
    align: "right",
    dateAlign: "left",
    block: { marginBottom: "30px" },
    name: {
      fontFamily: LIBRE_BASKERVILLE,
      fontSize: "21px",
      fontWeight: 700,
      lineHeight: 1.25,
      color: INK,
    },
    underlineName: { thickness: 1, gap: 7 },
    addressFormat: "single",
    address: {
      fontFamily: LIBRE_BASKERVILLE,
      fontSize: "10px",
      fontVariant: "small-caps",
      color: INK,
      lineHeight: 1.5,
      marginTop: "8px",
    },
  },

  // Bracketed: rule above the name, rule below the address. Also the fallback.
  "LLC-0007": {
    llc: "Legacy Senior Care",
    layout: "stacked",
    align: "center",
    dateAlign: "right",
    block: { marginBottom: "30px" },
    ruleAboveName: { kind: "single", thickness: 1, style: { marginBottom: "10px" } },
    name: {
      fontFamily: MERRIWEATHER,
      fontSize: "22px",
      fontWeight: 400,
      lineHeight: 1.25,
      color: INK,
    },
    addressFormat: "middot",
    address: {
      fontFamily: MERRIWEATHER,
      fontSize: "10px",
      color: INK,
      lineHeight: 1.5,
      marginTop: "8px",
    },
    ruleBelowAddress: { kind: "single", thickness: 1, style: { marginTop: "10px" } },
  },

  // Very light, very wide-tracked, no rules at all.
  "LLC-0008": {
    llc: "Love and Serenity",
    layout: "stacked",
    align: "left",
    dateAlign: "right",
    block: { marginBottom: "52px" },
    name: {
      fontFamily: RALEWAY,
      fontSize: "28px",
      fontWeight: 300,
      letterSpacing: "0.3em",
      lineHeight: 1.2,
      color: INK,
    },
    addressFormat: "single",
    address: {
      fontFamily: RALEWAY,
      fontSize: "9px",
      textTransform: "uppercase",
      letterSpacing: "0.22em",
      color: MUTED_INK,
      lineHeight: 1.6,
      marginTop: "16px",
    },
  },

  // Centred italic with a short hairline ornament between name and address.
  "LLC-0009": {
    llc: "Loving Legacy",
    layout: "stacked",
    align: "center",
    dateAlign: "center",
    block: { marginBottom: "30px" },
    name: {
      fontFamily: CRIMSON,
      fontSize: "26px",
      fontWeight: 600,
      fontStyle: "italic",
      lineHeight: 1.2,
      color: INK,
    },
    ornamentBelowName: { width: 40, thickness: 1, gap: 10 },
    addressFormat: "single",
    address: {
      fontFamily: CRIMSON,
      fontSize: "11px",
      fontVariant: "small-caps",
      letterSpacing: "0.04em",
      color: INK,
      lineHeight: 1.5,
      marginTop: "10px",
    },
  },

  // Left block sitting on a thick slate bar.
  "LLC-0010": {
    llc: "Sacramento Senior Living",
    layout: "stacked",
    align: "left",
    dateAlign: "right",
    block: { marginBottom: "30px" },
    name: {
      fontFamily: WORK_SANS,
      fontSize: "20px",
      fontWeight: 700,
      textTransform: "uppercase",
      letterSpacing: "0.04em",
      lineHeight: 1.2,
      color: INK,
    },
    addressFormat: "single",
    address: {
      fontFamily: WORK_SANS,
      fontSize: "10px",
      fontWeight: 400,
      color: INK,
      lineHeight: 1.5,
      marginTop: "6px",
    },
    ruleBelowBlock: { kind: "single", thickness: 4, color: SLATE, style: { marginTop: "10px" } },
  },

  // Inscriptional roman caps over a thin rule beneath the address.
  "LLC-0011": {
    llc: "Villa Natomas",
    layout: "stacked",
    align: "center",
    dateAlign: "right",
    block: { marginBottom: "30px" },
    name: {
      fontFamily: CINZEL,
      fontSize: "24px",
      fontWeight: 600,
      letterSpacing: "0.06em",
      lineHeight: 1.25,
      color: INK,
    },
    addressFormat: "single",
    address: {
      fontFamily: LATO,
      fontSize: "9px",
      textTransform: "uppercase",
      letterSpacing: "0.25em",
      color: INK,
      lineHeight: 1.6,
      marginTop: "10px",
    },
    ruleBelowAddress: { kind: "single", thickness: 1, style: { marginTop: "10px" } },
  },

  // Split row in italic display serif over a double hairline.
  "LLC-0012": {
    llc: "Vita Bella",
    layout: "split",
    dateAlign: "left",
    block: { marginBottom: "30px" },
    name: {
      fontFamily: PLAYFAIR,
      fontSize: "25px",
      fontWeight: 700,
      fontStyle: "italic",
      lineHeight: 1.15,
      color: INK,
    },
    addressFormat: "twoLine",
    address: {
      fontFamily: LATO,
      fontSize: "10px",
      color: INK,
      lineHeight: 1.5,
      textAlign: "right",
    },
    ruleBelowBlock: { kind: "double", thickness: 1, gap: 3, style: { marginTop: "10px" } },
  },
};

/**
 * Letterhead treatment for an llc_id, falling back to LLC-0007's.
 * @param {string|null|undefined} llcId
 */
export function getLetterheadStyle(llcId) {
  return LETTERHEAD_STYLES[llcId] || LETTERHEAD_STYLES[FALLBACK_LLC_ID];
}

/**
 * Split a stored one-field address into street / city-state-zip on the first
 * comma ("7124 Hayward Drive, Sacramento, CA 95828"). An address with no comma
 * degrades to street-only, which every addressFormat renders sensibly.
 *
 * @param {string|null|undefined} address
 * @returns {{ street: string, cityStateZip: string }}
 */
export function splitAddress(address) {
  const raw = String(address ?? "").trim();
  const comma = raw.indexOf(",");
  if (comma === -1) return { street: raw, cityStateZip: "" };
  return {
    street: raw.slice(0, comma).trim(),
    cityStateZip: raw.slice(comma + 1).trim(),
  };
}

/**
 * The address lines a given addressFormat renders, in order.
 * @param {string|null|undefined} address
 * @param {string} format "single" | "twoLine" | "middot"
 * @returns {string[]} empty when there is no address on file
 */
export function formatAddressLines(address, format) {
  const raw = String(address ?? "").trim();
  if (!raw) return [];
  if (format === "twoLine") {
    const { street, cityStateZip } = splitAddress(raw);
    return [street, cityStateZip].filter(Boolean);
  }
  if (format === "middot") {
    const { street, cityStateZip } = splitAddress(raw);
    return [[street, cityStateZip].filter(Boolean).join(" · ")];
  }
  return [raw];
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Format a plain calendar date ("YYYY-MM-DD", e.g. from todayLA()) as
 * "Month D, YYYY". Reads the literal Y-M-D parts and never constructs a Date,
 * so the printed date can't slide a day across a timezone boundary
 * (CLAUDE.md §3.10).
 *
 * @param {string|null|undefined} value
 * @returns {string} "" when empty or unparseable
 */
export function formatLetterDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? "").trim());
  if (!m) return "";
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${MONTH_NAMES[month - 1]} ${day}, ${year}`;
}
