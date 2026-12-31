// Turns phone photos of a paper document into ONE PDF file, entirely in the browser.
// No outside service ever sees the pages: jsPDF is already a dependency and the result is handed to the
// upload button that asked for it (the same file input state it always used).
import { todayLA } from "@/lib/dateLA";

export const SCAN_MAX_PAGES = 30;
export const SCAN_MAX_EDGE_PX = 1800; // longest side after shrinking; keeps a page near 300-500 KB
export const SCAN_JPEG_QUALITY = 0.72;
const LETTER_PT = { w: 612, h: 792 };
const MARGIN_PT = 18;

/** Largest rectangle with the image's shape that fits the page inside its margin, centred. Pure. */
export function fitImageToPage(imgW, imgH, page = LETTER_PT, margin = MARGIN_PT) {
  if (!(imgW > 0) || !(imgH > 0)) return null;
  const maxW = page.w - margin * 2;
  const maxH = page.h - margin * 2;
  const scale = Math.min(maxW / imgW, maxH / imgH);
  const w = imgW * scale;
  const h = imgH * scale;
  return { x: (page.w - w) / 2, y: (page.h - h) / 2, w, h };
}

/** Size after shrinking so the longest side is at most maxEdge. Never enlarges. Pure. */
export function shrunkSize(w, h, maxEdge = SCAN_MAX_EDGE_PX) {
  const longest = Math.max(w, h);
  if (!(longest > 0)) return { w: 0, h: 0 };
  if (longest <= maxEdge) return { w, h };
  const s = maxEdge / longest;
  return { w: Math.round(w * s), h: Math.round(h * s) };
}

/** "<label> scan 2026-12-31.pdf", safe for a file name. */
export function scanFileName(label, date = todayLA()) {
  const clean = String(label || "Scanned document").replace(/[^A-Za-z0-9 ._-]/g, "").replace(/\s+/g, " ").trim() || "Scanned document";
  return `${clean} scan ${date}.pdf`;
}

async function loadAsJpegDataUrl(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("A photo could not be read. Remove it and take it again."));
      el.src = url;
    });
    const { w, h } = shrunkSize(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return { dataUrl: canvas.toDataURL("image/jpeg", SCAN_JPEG_QUALITY), w, h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Photos (File[]) -> one PDF File, one photo per page, in order. Throws a plain-English Error on failure. */
export async function photosToPdfFile(photos, label) {
  if (!photos?.length) throw new Error("Take at least one photo first.");
  if (photos.length > SCAN_MAX_PAGES) throw new Error(`A scan can have at most ${SCAN_MAX_PAGES} pages.`);
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "letter", compress: true });
  for (let i = 0; i < photos.length; i += 1) {
    const { dataUrl, w, h } = await loadAsJpegDataUrl(photos[i]);
    const box = fitImageToPage(w, h);
    if (!box) throw new Error("A photo was empty. Remove it and take it again.");
    if (i > 0) pdf.addPage("letter", "portrait");
    pdf.addImage(dataUrl, "JPEG", box.x, box.y, box.w, box.h, undefined, "FAST");
  }
  const blob = pdf.output("blob");
  return new File([blob], scanFileName(label), { type: "application/pdf" });
}
