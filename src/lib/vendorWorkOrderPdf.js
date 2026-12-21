/**
 * Vendor work order PDF: every job picked for one vendor, grouped by home (address and phone), with the walkthrough photos.
 * Built in the browser with jsPDF. The vendor's payment note is NOT printed (it is for our accounting, not the vendor).
 */
import { jsPDF } from "jspdf";

const PAGE_W = 612; // US letter, points
const PAGE_H = 792;
const M = 40;
const PHOTO_W = 160;
const PHOTO_MAX_H = 130;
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

function fmtDate(d) {
  if (!d) return "";
  const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
  if (!y) return String(d);
  return new Date(y, m - 1, day).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * @param {object} p
 * @param {number|string} p.orderNo
 * @param {{name:string, specialty?:string, contact_phone?:string, contact_email?:string}} p.vendor
 * @param {Array} p.homes  groupJobsByHome() output
 * @param {Record<string,string>} p.photoUrlByPath  signed URL per stored path
 * @param {Record<string,{dataUrl:string,w:number,h:number}>} p.photos  loadPhotos() output, keyed by URL
 * @param {string} p.dateText  e.g. "Dec 21, 2026"
 * @returns {jsPDF}
 */
export function buildWorkOrderPdf({ orderNo, vendor, homes, photoUrlByPath = {}, photos = {}, dateText = "" }) {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  let y = M;
  const ensure = (h) => {
    if (y + h > PAGE_H - M) { doc.addPage(); y = M; }
  };
  const text = (str, { size = 10, bold = false, color = [20, 20, 20], indent = 0, gap = 4 } = {}) => {
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.setTextColor(...color);
    const lines = doc.splitTextToSize(String(str ?? ""), PAGE_W - 2 * M - indent);
    const lh = size * 1.25;
    for (const line of lines) {
      ensure(lh);
      doc.text(line, M + indent, y + size);
      y += lh;
    }
    y += gap;
  };

  text("Sacramento Senior Care", { size: 9, color: [90, 90, 90], gap: 0 });
  text(`Maintenance work order #${orderNo}`, { size: 18, bold: true, gap: 2 });
  text(`For: ${vendor?.name || "Vendor"}${vendor?.specialty ? ` (${vendor.specialty})` : ""}`, { size: 11, gap: 0 });
  if (dateText) text(`Date: ${dateText}`, { size: 10, color: [90, 90, 90], gap: 0 });
  const jobCount = (homes || []).reduce((n, h) => n + h.jobs.length, 0);
  text(`${jobCount} job${jobCount === 1 ? "" : "s"} at ${homes?.length || 0} home${homes?.length === 1 ? "" : "s"}. Please call the home before you arrive.`,
    { size: 10, gap: 10 });

  (homes || []).forEach((h) => {
    ensure(60);
    doc.setDrawColor(200);
    doc.line(M, y, PAGE_W - M, y);
    y += 8;
    text(h.home_number == null && !h.home_name ? "No home picked" : `Home #${h.home_number ?? "?"} ${h.home_name || ""}`.trim(), { size: 13, bold: true, gap: 0 });
    if (h.home_address) text(h.home_address, { size: 10, gap: 0 });
    if (h.home_phone) text(`Phone: ${h.home_phone}`, { size: 10, gap: 0 });
    y += 6;
    h.jobs.forEach((j, idx) => {
      ensure(40);
      text(`${idx + 1}. ${j.item_label || "Repair"}${j.urgent ? "  (URGENT)" : ""}`, { size: 11, bold: true, indent: 8, gap: 0 });
      if (j.note) text(`What we found: ${j.note}`, { size: 10, indent: 20, gap: 0 });
      if (j.plan === "buy_new") text("Plan: replace with new", { size: 10, indent: 20, gap: 0 });
      if (j.plan_note) text(`Note: ${j.plan_note}`, { size: 10, indent: 20, gap: 0 });
      const due = j.large_due || j.due_date;
      if (due) text(`Needed by: ${fmtDate(due)}`, { size: 10, indent: 20, gap: 2 });

      const keys = [...(j.photo_paths || []), ...(j.request_photo_urls || [])];
      const imgs = keys.map((p) => photos[photoUrlByPath[p]]).filter(Boolean);
      if (!imgs.length && keys.length) {
        text("(Photos could not be added to this PDF.)", { size: 9, indent: 20, color: [120, 120, 120] });
      }
      let x = M + 20;
      let rowH = 0;
      imgs.forEach((im) => {
        const ratio = Math.min(PHOTO_W / im.w, PHOTO_MAX_H / im.h);
        const w = im.w * ratio;
        const hh = im.h * ratio;
        if (x + w > PAGE_W - M) { y += rowH + PHOTO_GAP; x = M + 20; rowH = 0; }
        if (y + hh > PAGE_H - M) { doc.addPage(); y = M; x = M + 20; rowH = 0; }
        try {
          doc.addImage(im.dataUrl, imageFormat(im.dataUrl), x, y, w, hh);
        } catch {
          /* skip an image jsPDF cannot read */
        }
        x += w + PHOTO_GAP;
        rowH = Math.max(rowH, hh);
      });
      if (rowH) y += rowH + PHOTO_GAP;
      y += 6;
    });
  });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i += 1) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(`Work order #${orderNo} - page ${i} of ${pages}`, PAGE_W - M, PAGE_H - 20, { align: "right" });
  }
  return doc;
}
