/**
 * Email HTML colour hygiene (pure string functions, no DOM, so they run in
 * the browser, in vitest's node environment, and could run in an edge function).
 *
 * Why this exists: the composer's editor sits on the app theme, so text typed or
 * pasted there can carry an inline colour that only makes sense inside the app:
 *   - `color: hsl(var(--foreground))` (a theme variable; meaningless in a mail client,
 *     and light-on-white once the theme is dark), or
 *   - a copied computed colour such as `color: rgb(244, 246, 250)` (near-white text
 *     that was sitting on the dark app background).
 * Both arrive in the recipient's inbox as unreadable text.
 *
 * Scope is deliberately narrow. Only a declaration whose property is exactly
 * `color` is ever touched. `background-color`, `border-color`, `outline-color`,
 * `--tw-*` custom properties, links, images and every other style are left as is.
 */

// WCAG relative luminance threshold above which literal text colour counts as near-white.
export const NEAR_WHITE_LUMINANCE = 0.8;
// A background at or below this luminance counts as "dark", so light text on it is intentional.
export const DARK_BACKGROUND_LUMINANCE = 0.5;

const NAMED = {
  white: "#ffffff", snow: "#fffafa", ghostwhite: "#f8f8ff", whitesmoke: "#f5f5f5",
  ivory: "#fffff0", floralwhite: "#fffaf0", mintcream: "#f5fffa", azure: "#f0ffff",
  aliceblue: "#f0f8ff", honeydew: "#f0fff0", seashell: "#fff5ee", linen: "#faf0e6",
  oldlace: "#fdf5e6", lavenderblush: "#fff0f5",
  black: "#000000", navy: "#000080", darkblue: "#00008b", midnightblue: "#191970",
  darkslategray: "#2f4f4f", darkgray: "#a9a9a9", gray: "#808080", grey: "#808080",
  silver: "#c0c0c0", lightgray: "#d3d3d3", lightgrey: "#d3d3d3", gainsboro: "#dcdcdc",
  red: "#ff0000", blue: "#0000ff", green: "#008000", maroon: "#800000",
  purple: "#800080", teal: "#008080", olive: "#808000", brown: "#a52a2a",
  darkgreen: "#006400", darkred: "#8b0000", orange: "#ffa500", yellow: "#ffff00",
};

function clamp255(n) { return Math.max(0, Math.min(255, n)); }

function hslToRgb(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    t = (t + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

/** Parse a literal CSS colour to [r,g,b] (0-255). Alpha is ignored. null = not a plain literal. */
export function parseCssColor(raw) {
  if (typeof raw !== "string") return null;
  const v = raw.replace(/!important/i, "").trim().toLowerCase();
  if (!v || v.includes("var(")) return null;
  if (NAMED[v]) return parseCssColor(NAMED[v]);
  let m = v.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  m = v.match(/^rgba?\(\s*([^)]+)\)$/);
  if (m) {
    const parts = m[1].split(/[\s,\/]+/).filter(Boolean).slice(0, 3);
    if (parts.length < 3) return null;
    const rgb = parts.map((p) => (p.endsWith("%") ? (parseFloat(p) / 100) * 255 : parseFloat(p)));
    if (rgb.some((n) => Number.isNaN(n))) return null;
    return rgb.map(clamp255);
  }
  m = v.match(/^hsla?\(\s*([^)]+)\)$/);
  if (m) {
    const parts = m[1].split(/[\s,\/]+/).filter(Boolean).slice(0, 3);
    if (parts.length < 3) return null;
    const h = parseFloat(parts[0]);
    const s = parseFloat(parts[1]) / 100;
    const l = parseFloat(parts[2]) / 100;
    if ([h, s, l].some((n) => Number.isNaN(n))) return null;
    return hslToRgb(h, s, l);
  }
  return null;
}

/** WCAG relative luminance, 0 (black) to 1 (white). null when the colour is not a plain literal. */
export function relativeLuminance(raw) {
  const rgb = parseCssColor(raw);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Split a style attribute value on `;`, ignoring `;` inside (...) or quotes (e.g. url(data:...;base64,...)).
function splitDeclarations(css) {
  const out = [];
  let depth = 0, quote = null, cur = "";
  for (const ch of css) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === ";" && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function parseDecl(decl) {
  const i = decl.indexOf(":");
  if (i < 0) return { prop: "", value: "" };
  return { prop: decl.slice(0, i).trim().toLowerCase(), value: decl.slice(i + 1).trim() };
}

// True when this element declares a background that is dark (or may be: image/gradient), so light text is deliberate.
function hasDarkBackground(decls, bgcolorAttr) {
  const candidates = [];
  if (bgcolorAttr) candidates.push(bgcolorAttr);
  for (const d of decls) {
    const { prop, value } = parseDecl(d);
    if (prop === "background-color") candidates.push(value);
    if (prop === "background" || prop === "background-image") {
      // An image or gradient may be dark and we cannot tell: keep the text colour.
      if (/url\(|gradient\(/i.test(value)) return true;
      candidates.push(...value.split(/\s+(?![^(]*\))/));
    }
  }
  return candidates.some((c) => {
    const lum = relativeLuminance(c);
    return lum !== null && lum <= DARK_BACKGROUND_LUMINANCE;
  });
}

const TAG_RE = /<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/g;
const STYLE_RE = /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/i;
const BGCOLOR_RE = /\sbgcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

function rewriteStyles(html, shouldDrop) {
  if (typeof html !== "string" || !html || !/style\s*=/i.test(html)) return html;
  return html.replace(TAG_RE, (tag) => {
    const sm = tag.match(STYLE_RE);
    if (!sm) return tag;
    const quote = sm[2] !== undefined ? '"' : "'";
    const css = sm[2] !== undefined ? sm[2] : sm[3];
    const decls = splitDeclarations(css);
    const bm = tag.match(BGCOLOR_RE);
    const bgcolorAttr = bm ? (bm[1] ?? bm[2] ?? bm[3]) : "";
    const darkBg = hasDarkBackground(decls, bgcolorAttr);
    const kept = decls.filter((d) => {
      const { prop, value } = parseDecl(d);
      return !(prop === "color" && shouldDrop(value, darkBg));
    });
    if (kept.length === decls.length) return tag; // nothing removed: return the tag byte for byte
    if (kept.every((d) => !d.trim())) return tag.replace(sm[0], "");
    // Keep every surviving declaration exactly as written.
    return tag.replace(sm[0], `${sm[1]}${quote}${kept.map((d) => d.trim()).join("; ")};${quote}`);
  });
}

/**
 * Outgoing HTML: drop inline `color` declarations that (a) use var(--...), or
 * (b) are a literal near-white (luminance > 0.8) on an element with no dark background.
 */
export function sanitizeOutgoingEmailHtml(html) {
  return rewriteStyles(html, (value, darkBg) => {
    if (/var\(\s*--/i.test(value)) return true;
    const lum = relativeLuminance(value);
    return lum !== null && lum > NEAR_WHITE_LUMINANCE && !darkBg;
  });
}

/**
 * Viewer: ignore `color: hsl(var(--foreground))` on stored bodies (old messages
 * saved with the app's theme colour). Nothing else is changed.
 */
export function stripThemeForegroundColor(html) {
  return rewriteStyles(html, (value) =>
    /^hsl\(\s*var\(\s*--foreground\s*\)\s*\)\s*(!important)?$/i.test(value.trim()));
}
