// Download generated admission forms as .docx files, or combine them into ONE PDF (owner request 2026-12-16/17).
//
// A .docx opened on a Mac, a phone or a web preview can lose symbols (boxes became "?"). A PDF built here carries
// the pictures of the pages, so it looks the same everywhere. The pages are drawn in the browser from the saved
// .docx (docx-preview), photographed (html2canvas) and put into one letter-size PDF (jsPDF). Nothing is saved to the
// CRM and no server is involved, so it can be repeated freely. The form files themselves are unchanged.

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

/** items: [{ file_url, label }] in the order they should appear. Returns when the PDF has been handed to the browser. */
export async function downloadCombinedPdf(items, fileName) {
  const list = (items || []).filter((i) => i && i.file_url);
  if (list.length === 0) throw new Error("Nothing to put in the PDF.");
  const [{ renderAsync }, html2canvasMod, jspdfMod] = await Promise.all([
    import("docx-preview"),
    import("html2canvas"),
    import("jspdf"),
  ]);
  const html2canvas = html2canvasMod.default || html2canvasMod;
  const JsPDF = jspdfMod.jsPDF || jspdfMod.default;
  const pdf = new JsPDF({ unit: "pt", format: "letter", orientation: "portrait" });
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-10000px;top:0;width:900px;background:#fff;";
  document.body.appendChild(host);
  let first = true;
  try {
    for (const item of list) {
      const blob = await fetchDocx(item.file_url);
      const box = document.createElement("div");
      host.appendChild(box);
      await renderAsync(blob, box, undefined, {
        className: "docx",
        inWrapper: false,
        ignoreWidth: false,
        ignoreHeight: false,
        breakPages: true,
        renderHeaders: true,
        renderFooters: true,
      });
      if (document.fonts?.ready) await document.fonts.ready;
      const pages = box.querySelectorAll("section.docx");
      for (const page of pages) {
        const canvas = await html2canvas(page, { scale: 1.6, backgroundColor: "#ffffff", useCORS: true, logging: false });
        // A form page taller than a letter page (the renderer keeps some forms as one long page) is cut into
        // letter-height slices instead of being shrunk until it cannot be read.
        const sliceH = Math.floor((canvas.width * H) / W);
        const slices = Math.max(1, Math.ceil((canvas.height - 2) / sliceH));
        for (let i = 0; i < slices; i++) {
          const h = Math.min(sliceH, canvas.height - i * sliceH);
          const part = document.createElement("canvas");
          part.width = canvas.width;
          part.height = h;
          part.getContext("2d").drawImage(canvas, 0, i * sliceH, canvas.width, h, 0, 0, canvas.width, h);
          if (!first) pdf.addPage();
          first = false;
          pdf.addImage(part.toDataURL("image/jpeg", 0.85), "JPEG", 0, 0, W, (h * W) / canvas.width);
        }
      }
    }
  } finally {
    host.remove();
  }
  if (first) throw new Error("The forms had no pages to print.");
  pdf.save(`${safePdfName(fileName)}.pdf`);
}
