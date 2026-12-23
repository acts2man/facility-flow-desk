/**
 * Make links inside a rendered email open in a new browser tab, so clicking one
 * never replaces the CRM tab the person is working in.
 *
 * Pure string function (no DOM). Only <a> tags whose href is http(s) are touched;
 * mailto:, tel:, #anchors and relative/in-app links are left exactly as they were.
 * Any existing target/rel on those tags is replaced with target="_blank" and
 * rel="noopener noreferrer". Nothing else in the HTML is changed or removed.
 */
const A_TAG = /<a\b([^>]*)>/gi;
const HREF = /\shref\s*=\s*(?:"\s*([^"]*)"|'\s*([^']*)'|([^\s>]+))/i;

export function openEmailLinksInNewTab(html) {
  if (typeof html !== "string" || !html) return html || "";
  return html.replace(A_TAG, (whole, attrs) => {
    const m = HREF.exec(" " + attrs);
    const href = m ? (m[1] ?? m[2] ?? m[3] ?? "") : "";
    if (!/^https?:/i.test(href.trim())) return whole;
    const cleaned = attrs
      .replace(/\s(?:target|rel)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/\/\s*$/, "");
    return `<a${cleaned} target="_blank" rel="noopener noreferrer">`;
  });
}
