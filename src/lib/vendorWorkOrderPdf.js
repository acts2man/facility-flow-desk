/**
 * Vendor work order PDF: every job picked for one vendor, grouped by home (address and phone), with the walkthrough photos.
 * Built in the browser with jsPDF. The vendor's payment note is NOT printed (it is for our accounting, not the vendor).
 */
import { jsPDF } from "jspdf";
import { STRINGS, jobHeading, fmtOrderDate } from "@/lib/workOrderLanguage";

const PAGE_W = 612; // US letter, points
const PAGE_H = 792;
const M = 40;
const PHOTO_W = 230;
const PHOTO_MAX_H = 180;
const PHOTO_GAP = 10;

function imageFormat(dataUrl) {
  const m = /^data:image\/([a-z0-9+.-]+)/i.exec(dataUrl || "");
  const t = (m?.[1] || "").toLowerCase();
  if (t.includes("png")) return "PNG";
  if (t.includes("webp")) return "WEBP";
  return "JPEG";
}

/** Fetch signed photo URLs as data URLs with their size. Photos that fail are skipped. -> { url: { dataUrl, w, h } } */
export async function loadPhotos(urls) {
  const out = {};
  await Promise.all((urls || []).filter(Boolean).map(async (url) => {
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const blob = await res.blob();
      const dataUrl = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(blob);
      });
      const size = await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth || 4, h: img.naturalHeight || 3 });
        img.onerror = () => resolve({ w: 4, h: 3 });
        img.src = dataUrl;
      });
      out[url] = { dataUrl, ...size };
    } catch {
      /* a photo that cannot be loaded is left out of the PDF */
    }
  }));
  return out;
}

/**
 * Large, plain layout for a tradesperson: each home in a shaded block (name, address, phone), each job headed by WHAT NEEDS
 * FIXING, the area below it, then when it is needed and the photos. In Spanish the English original is printed small under the job.
 * @param {object} p
 * @param {number|string} p.orderNo
 * @param {{name:string, specialty?:string}} p.vendor
 * @param {Array} p.homes  groupJobsByHome() output
 * @param {Record<string,string>} p.photoUrlByPath  signed URL per stored path
 * @param {Record<string,{dataUrl:string,w:number,h:number}>} p.photos  loadPhotos() output, keyed by URL
 * @param {string} p.dateText  e.g. "Dec 21, 2026"
 * @param {"en"|"es"} p.lang
 * @param {(s:string)=>string} p.translate  English text -> text in `lang` (identity for English)
 * @returns {jsPDF}
 */
export function buildWorkOrderPdf({ orderNo, vendor, homes, photoUrlByPath = {}, photos = {}, dateText = "", lang = "en", translate = (s) => s }) {
  const T = STRINGS[lang] || STRINGS.en;
  const spanish = lang === "es";
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  let y = M;
  const ensure = (h) => {
    if (y + h > PAGE_H - M) { doc.addPage(); y = M; }
  };
  const text = (str, { size = 12, bold = false, color = [20, 20, 20], indent = 0, gap = 4 } = {}) => {
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.setTextColor(...color);
    const lines = doc.splitTextToSize(String(str ?? ""), PAGE_W - 2 * M - indent);
    const lh = size * 1.3;
    for (const line of lines) {
      ensure(lh);
      doc.text(line, M + indent, y + size);
      y += lh;
    }
    y += gap;
  };

  const homesList = homes || [];
  const jobCount = homesList.reduce((n, h) => n + h.jobs.length, 0);
  const homeLine = (h) => (h.home_number == null && !h.home_name ? T.noHome : `${T.home} #${h.home_number ?? "?"} ${h.home_name || ""}`.trim());

  // No company line (owner rule 2026-12-30: a printed page never names Sacramento Senior Care); the home is named below.
  text(`${T.title} #${orderNo}`, { size: 22, bold: true, gap: 4 });
  // Header: where and what, in one glance. One home: its name and address. Several: how many.
  if (homesList.length === 1) {
    text(homeLine(homesList[0]), { size: 16, bold: true, gap: 0 });
    if (homesList[0].home_address) text(homesList[0].home_address, { size: 14, gap: 4 });
  }
  const specialty = vendor?.specialty ? ` (${translate(vendor.specialty)})` : "";
  text(`${T.for}: ${vendor?.name || ""}${specialty}`, { size: 12, gap: 0 });
  if (dateText) text(`${T.date}: ${dateText}`, { size: 12, color: [90, 90, 90], gap: 0 });
  text(T.jobs(jobCount, homesList.length), { size: 12, gap: 12 });

  homesList.forEach((h) => {
    ensure(110);
    // Shaded home block: name, address, phone.
    const blockH = 24 + (h.home_address ? 20 : 0) + (h.home_phone ? 18 : 0) + 10;
    doc.setFillColor(232, 238, 246);
    doc.rect(M - 6, y, PAGE_W - 2 * M + 12, blockH, "F");
    let by = y + 8;
    doc.setFont("helvetica", "bold"); doc.setFontSize(18); doc.setTextColor(15, 30, 60);
    doc.text(homeLine(h), M, by + 16); by += 24;
    if (h.home_address) { doc.setFont("helvetica", "normal"); doc.setFontSize(14); doc.text(h.home_address, M, by + 12); by += 20; }
    if (h.home_phone) { doc.setFont("helvetica", "normal"); doc.setFontSize(13); doc.text(`${T.phone}: ${h.home_phone}`, M, by + 11); }
    y += blockH + 10;

    h.jobs.forEach((j, idx) => {
      ensure(80);
      const hd = jobHeading(j);
      text(`${idx + 1}. ${translate(hd.headline)}${j.urgent ? `   (${T.urgent})` : ""}`, { size: 16, bold: true, gap: 2, color: j.urgent ? [170, 20, 20] : [20, 20, 20] });
      if (hd.area) text(`${T.area}: ${translate(hd.area)}`, { size: 12, indent: 16, gap: 1, color: [70, 70, 70] });
      if (hd.details) text(`${T.found}: ${translate(hd.details)}`, { size: 12, indent: 16, gap: 1 });
      if (j.plan === "buy_new") text(T.planNew, { size: 12, indent: 16, gap: 1 });
      if (j.plan_note) text(`${T.note}: ${translate(j.plan_note)}`, { size: 12, indent: 16, gap: 1 });
      const due = j.large_due || j.due_date;
      if (due) text(`${T.needed}: ${fmtOrderDate(due, lang)}`, { size: 12, bold: true, indent: 16, gap: 2 });
      if (spanish) {
        const orig = [hd.headline, hd.area && `(${hd.area})`, hd.details].filter(Boolean).join(" - ");
        text(`${T.original}: ${orig}`, { size: 9, indent: 16, gap: 3, color: [120, 120, 120] });
      }

      const keys = [...(j.photo_paths || []), ...(j.request_photo_urls || [])];
      const imgs = keys.map((p) => photos[photoUrlByPath[p]]).filter(Boolean);
      if (!imgs.length && keys.length) text(T.noPhotos, { size: 10, indent: 16, color: [120, 120, 120] });
      let x = M + 16;
      let rowH = 0;
      imgs.forEach((im) => {
        const ratio = Math.min(PHOTO_W / im.w, PHOTO_MAX_H / im.h);
        const w = im.w * ratio;
        const hh = im.h * ratio;
        if (x + w > PAGE_W - M) { y += rowH + PHOTO_GAP; x = M + 16; rowH = 0; }
        if (y + hh > PAGE_H - M) { doc.addPage(); y = M; x = M + 16; rowH = 0; }
        try {
          doc.addImage(im.dataUrl, imageFormat(im.dataUrl), x, y, w, hh);
        } catch {
          /* skip an image jsPDF cannot read */
        }
        x += w + PHOTO_GAP;
        rowH = Math.max(rowH, hh);
      });
      if (rowH) y += rowH + PHOTO_GAP;
      ensure(14);
      doc.setDrawColor(215);
      doc.line(M, y, PAGE_W - M, y);
      y += 12;
    });
  });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i += 1) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(120);
    doc.text(`${T.title} #${orderNo} - ${T.page} ${i} ${T.of} ${pages}`, PAGE_W - M, PAGE_H - 20, { align: "right" });
  }
  return doc;
}
