// Download generated admission forms as .docx files, or combine them into ONE PDF (owner request 2026-12-16/17).
//
// A .docx opened on a Mac, a phone or a web preview can lose symbols (boxes became "?"). A PDF built here carries
// the pictures of the pages, so it looks the same everywhere. The pages are drawn in the browser from the saved
// .docx (docx-preview), pictured and put into one letter-size PDF (jsPDF). Nothing is saved to the CRM and no server
// is involved, so it can be repeated freely. The form files themselves are unchanged.
//
// Two things keep the text on its lines (2026-12-28). The form is drawn in its own empty frame, so the CRM's page
// styles cannot stretch it. And the browser itself makes the picture (an SVG holding the page), instead of
// html2canvas redrawing every word, which set text a few pixels low, so rules ran through it, and broke words in two.
// html2canvas stays only as the fallback for a browser that refuses the first way.

import { resolveStorageUrl } from "@/lib/storageUrls";

export function safePdfName(s) {
  return String(s || "Admission packet").replace(/[^A-Za-z0-9._ -]+/g, "").trim().replace(/\s+/g, "_") || "Admission_packet";
}

async function fetchDocx(fileUrl) {
  const url = await resolveStorageUrl(fileUrl);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not read the file (${res.status}).`);
  return res.blob();
}

function saveBlob(blob, name) {
  const a = document.createElement("a");
  const href = URL.createObjectURL(blob);
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10000);
}

/** Download one saved form as a .docx file. */
export async function downloadDocx(fileUrl, name) {
  saveBlob(await fetchDocx(fileUrl), `${safePdfName(name)}.docx`);
}

const PAGE_W = 816; // US letter at 96 px per inch
const PAGE_H = 1056;
const SCALE = 2;
// Room kept above the footer on a long page: the picture of the words can sit a few pixels lower than where they were
// measured, which showed the last line of a page half hidden behind the footer (Troy, 2026-12-30). Cutting earlier moves that line whole to the next page.
const CUT_MARGIN = 28;

/**
 * Where to cut a long page. `boxes` are the things that must stay whole (text lines, table rows): [{ top, bottom }].
 * Returns the slices [{ from, to }] that cover 0..height, none taller than `avail`.
 */
export function pageSlices(height, avail, boxes) {
  const out = [];
  let from = 0;
  while (height - from > avail + 1) {
    let cut = from + avail;
    for (let moved = true; moved;) {
      moved = false;
      for (const b of boxes) {
        // A box taller than a page can only be cut through.
        if (b.top < cut - 0.5 && b.bottom > cut + 0.5 && b.bottom - b.top <= avail && b.top > from + 1) {
          cut = b.top;
          moved = true;
        }
      }
    }
    out.push({ from, to: cut });
    from = cut;
  }
  out.push({ from, to: Math.max(height, from) });
  return out;
}

/** Text nodes under `el`, with a way to rewrite "Page 1 of 1" (Word keeps an old number; the real one is set here). */
export function setPageNumbers(el, page, pages) {
  if (!el) return;
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* text */);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const text = nodes.map((n) => n.data).join("");
  const m = /(Page\s*)(\d+)(\s*of\s*)(\d+)/i.exec(text);
  if (!m) return;
  const firstAt = m.index + m[1].length;
  const secondAt = firstAt + m[2].length + m[3].length;
  // Last one first, so the earlier position stays right.
  for (const [at, len, value] of [[secondAt, m[4].length, pages], [firstAt, m[2].length, page]]) {
    let pos = 0;
    let left = len;
    for (const n of nodes) {
      const start = Math.max(at - pos, 0);
      const size = n.data.length;
      if (left > 0 && at < pos + size && at + len > pos) {
        const take = Math.min(left, size - start);
        n.data = n.data.slice(0, start) + (left === len ? String(value) : "") + n.data.slice(start + take);
        left -= take;
      }
      pos += size;
    }
  }
}

/** An empty page of its own, so none of the CRM's styles reach the form. */
async function openFrame() {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${PAGE_W}px;height:${PAGE_H}px;border:0;background:#fff;`;
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  doc.open();
  doc.write("<!DOCTYPE html><html><head></head><body></body></html>");
  doc.close();
  // On the element itself: docx-preview empties the head, and a margin here would shift every picture.
  doc.body.style.cssText = "margin:0;padding:0;background:#fff;";
  return frame;
}

/** The header and footer lines are "left text [tab] right text": push what follows the tab to the right edge. */
function placeRightTabs(doc) {
  for (const p of doc.querySelectorAll("section.docx > header p, section.docx > footer p")) {
    if ((p.textContent.match(/\t/g) || []).length !== 1) continue;
    const run = [...p.children].find((c) => c.textContent.startsWith("\t"));
    if (!run) continue;
    const walker = doc.createTreeWalker(run, 4);
    while (walker.nextNode()) walker.currentNode.data = walker.currentNode.data.replace("\t", "");
    // Everything from the tab on moves together.
    const right = doc.createElement("span");
    right.style.marginLeft = "auto";
    p.insertBefore(right, run);
    while (right.nextSibling) right.appendChild(right.nextSibling);
    const left = doc.createElement("span");
    while (p.firstChild !== right) left.appendChild(p.firstChild);
    p.insertBefore(left, right);
    p.style.display = "flex";
    p.style.alignItems = "baseline";
    p.style.whiteSpace = "pre-wrap";
  }
}

/** Things on the page that must not be cut in two, measured from the top of `article`. */
function wholeBoxes(article) {
  const doc = article.ownerDocument;
  const top = article.getBoundingClientRect().top;
  const boxes = [];
  const add = (r) => { if (r.height > 0) boxes.push({ top: r.top - top, bottom: r.bottom - top }); };
  const walker = doc.createTreeWalker(article, 4);
  const range = doc.createRange();
  while (walker.nextNode()) {
    if (!walker.currentNode.data.trim()) continue;
    range.selectNodeContents(walker.currentNode);
    for (const r of range.getClientRects()) add(r);
  }
  for (const row of article.querySelectorAll("tr, img")) add(row.getBoundingClientRect());
  // Short paragraphs stay whole, and a heading (ruled underneath) or a lead-in ("Check one:") stays with what follows.
  const win = doc.defaultView;
  for (const p of article.querySelectorAll("p")) {
    const text = p.textContent.trim();
    if (!text) continue;
    const a = p.getBoundingClientRect();
    if (a.height <= 80) add(a);
    const next = p.nextElementSibling;
    if (!next || !(text.endsWith(":") || win.getComputedStyle(p).borderBottomStyle !== "none")) continue;
    const b = next.getBoundingClientRect();
    boxes.push({ top: a.top - top, bottom: Math.min(b.bottom, a.bottom + 60) - top });
  }
  return boxes;
}

/** A picture of one window (x, y, w, h) of the frame's page. */
async function snap(doc, { x, y, w, h }, html2canvas) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * SCALE);
  canvas.height = Math.max(1, Math.round(h * SCALE));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const W = doc.documentElement.scrollWidth;
  const H = doc.documentElement.scrollHeight;
  try {
    const xs = new XMLSerializer();
    const styles = [...doc.querySelectorAll("style")].map((s) => xs.serializeToString(s)).join("");
    const body = [...doc.body.children].filter((e) => e.tagName !== "STYLE").map((e) => xs.serializeToString(e)).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}">` +
      `<foreignObject x="0" y="0" width="${W}" height="${H}"><div xmlns="http://www.w3.org/1999/xhtml" style="margin:0;background:#fff">${styles}${body}</div></foreignObject></svg>`;
    const img = new Image();
    await new Promise((ok, no) => {
      img.onload = ok;
      img.onerror = () => no(new Error("The page picture could not be made."));
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
    // Laid out at normal size, like the frame, and only then drawn larger: text wraps and sits where it was measured.
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    canvas.toDataURL("image/jpeg", 0.1); // throws here when the browser will not let the picture be read
    return canvas;
  } catch (err) {
    console.warn("packetPdf: using the fallback page picture", err);
    return html2canvas(doc.body, {
      x, y, width: w, height: h, scale: SCALE, backgroundColor: "#ffffff", logging: false, windowWidth: W, windowHeight: H,
    });
  }
}

/** Draw one .docx and hand each finished letter page (a canvas) to `onPage`. */
export async function renderDocxPages(blob, onPage) {
  const [{ renderAsync }, html2canvasMod] = await Promise.all([import("docx-preview"), import("html2canvas")]);
  const html2canvas = html2canvasMod.default || html2canvasMod;
  const frame = await openFrame();
  try {
    const doc = frame.contentDocument;
    await renderAsync(blob, doc.body, doc.head, {
      className: "docx",
      inWrapper: false,
      ignoreWidth: false,
      ignoreHeight: false,
      breakPages: true,
      renderHeaders: true,
      renderFooters: true,
      useBase64URL: true,
    });
    placeRightTabs(doc);
    if (doc.fonts?.ready) await doc.fonts.ready;
    await Promise.all([...doc.images].map((i) => i.decode?.().catch(() => {})));

    // Hold every paragraph at its measured height, so the picture can never drift away from the measured cuts.
    const held = [...doc.querySelectorAll("section.docx p")].map((p) => [p, doc.defaultView.getComputedStyle(p).height]);
    for (const [p, height] of held) p.style.height = height;

    const plan = [];
    for (const section of doc.querySelectorAll("section.docx")) {
      const s = section.getBoundingClientRect();
      const article = section.querySelector("article") || section;
      const a = article.getBoundingClientRect();
      const base = { section, x: s.left, w: s.width, y: s.top };
      if (s.height <= PAGE_H + 1) {
        plan.push({ ...base, bands: [{ y: s.top, h: s.height, at: 0 }] });
        continue;
      }
      // A long section repeats its header and footer on every page it runs over.
      // The header or footer can be taller than the page margin and reach into the body area: cut them at their real edges,
      // not at the body's, or their text is clipped (Troy, 2026-12-30: footer half hidden).
      const hr = section.querySelector("header")?.getBoundingClientRect();
      const fr = section.querySelector("footer")?.getBoundingClientRect();
      const head = Math.max(a.top, hr && hr.height > 0 ? hr.bottom + 4 : a.top) - s.top;
      const foot = s.bottom - Math.min(a.bottom, fr && fr.height > 0 ? fr.top : a.bottom);
      for (const { from, to } of pageSlices(a.height, PAGE_H - head - foot - CUT_MARGIN, wholeBoxes(article))) {
        plan.push({
          ...base,
          bands: [
            { y: s.top, h: head, at: 0 },
            { y: a.top + from, h: to - from + 2, at: head }, // +2: a table row's bottom rule sits just under its measured box
            { y: s.bottom - foot, h: foot, at: PAGE_H - foot },
          ],
        });
      }
    }
    for (let i = 0; i < plan.length; i++) {
      const { section, x, w, bands } = plan[i];
      setPageNumbers(section.querySelector("footer"), i + 1, plan.length);
      setPageNumbers(section.querySelector("header"), i + 1, plan.length);
      const page = document.createElement("canvas");
      page.width = Math.round(PAGE_W * SCALE);
      page.height = PAGE_H * SCALE;
      const ctx = page.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, page.width, page.height);
      for (const b of bands) {
        if (b.h < 1) continue;
        const part = await snap(doc, { x, y: b.y, w, h: b.h }, html2canvas);
        ctx.drawImage(part, 0, Math.round(b.at * SCALE));
      }
      await onPage(page);
    }
  } finally {
    frame.remove();
  }
}

/** items: [{ file_url, label }] in the order they should appear. Returns when the PDF has been handed to the browser. */
export async function downloadCombinedPdf(items, fileName) {
  const list = (items || []).filter((i) => i && i.file_url);
  if (list.length === 0) throw new Error("Nothing to put in the PDF.");
  const jspdfMod = await import("jspdf");
  const JsPDF = jspdfMod.jsPDF || jspdfMod.default;
  const pdf = new JsPDF({ unit: "pt", format: "letter", orientation: "portrait" });
  let first = true;
  for (const item of list) {
    await renderDocxPages(await fetchDocx(item.file_url), (canvas) => {
      if (!first) pdf.addPage();
      first = false;
      pdf.addImage(canvas.toDataURL("image/jpeg", 0.85), "JPEG", 0, 0, pdf.internal.pageSize.getWidth(), pdf.internal.pageSize.getHeight());
    });
  }
  if (first) throw new Error("The forms had no pages to print.");
  pdf.save(`${safePdfName(fileName)}.pdf`);
}
