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
// Room left free above the footer: the picture of a page can come out a few pixels taller than it was measured.
const SLACK = 14;
// Room between the header's rule and the first line of a page that carries on from the one before.
const TOP_GAP = 8;
// A table no taller than this share of a page is moved to the next page whole; a taller one may break between rows.
const WHOLE_TABLE = 0.45;

/**
 * Which things go on which page. `units` are the lines-together pieces of a form in order (a paragraph, a table, a table
 * row): [{ top, bottom, keep, blank }]. `keep` = must be on the same page as the next one. Returns [[index, ...], ...]:
 * every unit that is not blank is on exactly one page, and nothing is ever split. Blank spacers at a page's edge drop out.
 */
export function planPages(units, avail) {
  const pages = [];
  const last = units.findLastIndex((u) => !u.blank);
  let from = 0;
  while (from <= last) {
    while (units[from].blank && pages.length > 0) from++;
    let to = from + 1; // one past the last unit on this page; a single piece taller than a page still gets its page
    for (let i = from; i <= last; i++) {
      if (units[i].blank) continue;
      if (units[i].bottom - units[from].top > avail) break;
      to = i + 1;
    }
    if (to <= last) {
      let cut = to;
      while (cut > from && (units[cut - 1].keep || units[cut - 1].blank)) cut--;
      if (cut > from) to = cut; // a kept-together run longer than a page has to break somewhere
    }
    const page = [];
    for (let i = from; i < to; i++) page.push(i);
    while (page.length > 1 && units[page.at(-1)].blank) page.pop();
    pages.push(page);
    from = to;
  }
  return pages;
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

// A tab is drawn as itself or as one wide space, depending on how the form stored it.
const TAB = /[\t\u2003]/;
const TAB_ALL = /[\t\u2003]/g;

/** The header and footer lines are "left text [tab] right text": push what follows the tab to the right edge. */
function placeRightTabs(doc) {
  for (const p of doc.querySelectorAll("section.docx > header p, section.docx > footer p")) {
    if ((p.textContent.match(TAB_ALL) || []).length !== 1) continue;
    let run = [...p.children].find((c) => TAB.test(c.textContent));
    if (!run) continue;
    if (run.textContent.search(TAB) !== 0) {
      // Left text, tab and right text in one piece (the rate form): split it at the tab.
      const find = doc.createTreeWalker(run, 4);
      while (find.nextNode() && !TAB.test(find.currentNode.data));
      const cut = doc.createRange();
      cut.setStart(find.currentNode, find.currentNode.data.search(TAB));
      cut.setEndAfter(run.lastChild);
      const rest = run.cloneNode(false);
      rest.appendChild(cut.extractContents());
      run.after(rest);
      run = rest;
    }
    const walker = doc.createTreeWalker(run, 4);
    while (walker.nextNode()) walker.currentNode.data = walker.currentNode.data.replace(TAB, "");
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

/** The pieces of a form that stay whole, in order, with where they sit and which must stay with the next one. */
function readUnits(article, avail) {
  const win = article.ownerDocument.defaultView;
  const units = [];
  for (const el of article.children) {
    const r = el.getBoundingClientRect();
    const rows = el.tagName === "TABLE" ? [...el.rows] : [];
    if (rows.length > 1 && r.height > avail * WHOLE_TABLE) {
      // A cell spanning several rows holds those rows together. The first row (the column names) stays with the next.
      let held = 1;
      rows.forEach((row, i) => {
        const b = row.getBoundingClientRect();
        held = Math.max(held, i + Math.max(...[...row.cells].map((c) => c.rowSpan || 1), 1) - 1);
        units.push({ el: row, table: el, top: b.top, bottom: b.bottom, keep: i < held && i < rows.length - 1, blank: false, text: "" });
      });
      continue;
    }
    const text = el.textContent.trim();
    const isP = el.tagName === "P";
    const runs = isP ? [...el.querySelectorAll("span")].filter((n) => !n.children.length && n.textContent.trim()) : [];
    units.push({
      el, top: r.top, bottom: r.bottom, text,
      blank: isP && !text && !el.querySelector("img, svg"),
      ruled: isP && !!text && win.getComputedStyle(el).borderBottomStyle !== "none",
      bold: runs.length > 0 && text.length <= 90 && runs.every((n) => Number(win.getComputedStyle(n).fontWeight) >= 600),
      keep: false,
    });
  }
  const next = (i) => units.findIndex((u, j) => j > i && !u.blank);
  units.forEach((u, i) => {
    if (u.table || u.blank) return;
    const n = units[next(i)];
    // A heading, a lead-in ("Check one:") or a lone "B." stays with what follows; a line stays with its initials or reference.
    if (u.ruled || (u.el.tagName === "P" && (u.bold || u.text.endsWith(":") || u.text.length <= 3))) u.keep = true;
    if (n && (/initials\)?$/i.test(n.text) || /^reference:/i.test(n.text))) u.keep = true;
  });
  // The signing section (heading, wording, names, boxes and every signature line) is one block.
  units.forEach((u, i) => {
    if (!u.ruled || !/signature|acknowledg/i.test(u.text)) return;
    let end = units.findIndex((x, j) => j > i && x.ruled);
    if (end < 0) end = units.length;
    while (end > i && units[end - 1].blank) end--;
    if (units[end - 1].bottom - u.top > avail) return;
    for (let j = i; j < end - 1; j++) units[j].keep = true;
  });
  return units;
}

/** Turn one long section into real letter pages, each with its own header, words and footer. Nothing is cropped. */
function paginate(section) {
  const article = section.querySelector(":scope > article");
  if (!article) return [section];
  const headerEl = section.querySelector(":scope > header");
  const footerEl = section.querySelector(":scope > footer");
  const extras = [...section.children].filter((c) => c !== article && c !== headerEl && c !== footerEl);
  const blankPage = () => {
    const page = section.cloneNode(false);
    page.style.height = `${PAGE_H}px`;
    page.style.minHeight = "0";
    page.style.overflow = "hidden";
    const body = article.cloneNode(false);
    body.style.flexShrink = "0";
    if (headerEl) page.appendChild(headerEl.cloneNode(true));
    page.appendChild(body);
    if (footerEl) page.appendChild(footerEl.cloneNode(true));
    return { page, body };
  };
  // An empty page tells how much room the header and footer really leave.
  const probe = blankPage();
  section.before(probe.page);
  const p = probe.page.getBoundingClientRect();
  const foot = probe.page.querySelector(":scope > footer")?.getBoundingClientRect();
  const padding = parseFloat(section.ownerDocument.defaultView.getComputedStyle(section).paddingBottom) || 0;
  const bottom = Math.min(p.bottom - padding, foot && foot.height > 0 ? foot.top : p.bottom);
  const avail = bottom - probe.body.getBoundingClientRect().top - SLACK - TOP_GAP;
  probe.page.remove();

  const units = readUnits(article, avail);
  const groups = planPages(units, avail);
  if (groups.length === 0) groups.push([]);
  // Heights are read before anything moves.
  const tall = groups.map((g) => (g.length ? units[g.at(-1)].bottom - units[g[0]].top : 0));
  const pages = groups.map((group, k) => {
    const { page, body } = blankPage();
    let shell = null;
    for (const i of group) {
      const { el, table } = units[i];
      if (!table) {
        body.appendChild(el);
        shell = null;
      } else {
        if (shell?.of !== table) {
          const copy = table.cloneNode(false);
          for (const c of table.querySelectorAll(":scope > colgroup")) copy.appendChild(c.cloneNode(true));
          body.appendChild(copy);
          shell = { of: table, copy };
        }
        shell.copy.appendChild(el);
      }
    }
    if (k > 0 && body.firstElementChild) {
      body.firstElementChild.style.marginTop = "0";
      body.style.paddingTop = `${TOP_GAP}px`;
    }
    // One piece taller than a page is drawn smaller rather than cut.
    if (tall[k] > avail) body.style.zoom = String(avail / tall[k]);
    section.before(page);
    return page;
  });
  for (const x of extras) pages.at(-1).appendChild(x);
  section.remove();
  return pages;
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

    // Hold every paragraph and table row at its measured height: the picture is laid out a second time by the browser, and
    // on some computers its table rows came out shorter, which moved the words away from where they were measured.
    const held = [...doc.querySelectorAll("section.docx p, section.docx tr")].map((e) => [e, e.getBoundingClientRect().height]);
    for (const [e, height] of held) {
      if (e.tagName === "P") e.style.boxSizing = "border-box";
      e.style.height = `${height}px`;
    }

    // Real pages first, pictures second: every page is its own fixed-size sheet, so a picture is always a whole page and a
    // small difference between the two layouts can only use up spare room, never cut a line.
    const pages = [...doc.querySelectorAll("section.docx")].flatMap((section) =>
      section.getBoundingClientRect().height <= PAGE_H + 1 ? [section] : paginate(section));
    for (const page of pages) page.style.height = `${page.getBoundingClientRect().height}px`; // no page can push the next one
    pages.forEach((page, i) => {
      setPageNumbers(page.querySelector(":scope > footer"), i + 1, pages.length);
      setPageNumbers(page.querySelector(":scope > header"), i + 1, pages.length);
    });
    for (const section of pages) {
      const s = section.getBoundingClientRect();
      const page = document.createElement("canvas");
      page.width = PAGE_W * SCALE;
      page.height = PAGE_H * SCALE;
      const ctx = page.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, page.width, page.height);
      ctx.drawImage(await snap(doc, { x: s.left, y: s.top, w: s.width, h: s.height }, html2canvas), 0, 0);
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
