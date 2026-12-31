import React, { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Camera, Loader2, X } from "lucide-react";
import { photosToPdfFile, SCAN_MAX_PAGES } from "@/lib/scanToPdf";

/**
 * "Scan with phone": take one photo per page, then make one PDF and hand it to `onFile(file)`, which is the same
 * place the plain file box puts a chosen file. Camera input has `capture` so a phone opens its camera; on a computer it
 * opens the normal file picker. Photos stay in this screen's memory only and are never uploaded by this component.
 * Props: label (names the PDF), onFile(File), disabled.
 */
export default function ScanDocumentButton({ label, onFile, disabled = false }) {
  const inputRef = useRef(null);
  const [pages, setPages] = useState([]); // [{ file, url }]
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function addPhotos(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    setError("");
    setPages((cur) => [...cur, ...files.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, SCAN_MAX_PAGES));
  }
  function removePage(i) {
    setPages((cur) => { URL.revokeObjectURL(cur[i]?.url); return cur.filter((_, k) => k !== i); });
  }
  function clearAll() {
    pages.forEach((p) => URL.revokeObjectURL(p.url));
    setPages([]);
  }
  async function finish() {
    setBusy(true); setError("");
    try {
      const file = await photosToPdfFile(pages.map((p) => p.file), label);
      onFile(file);
      clearAll();
    } catch (err) {
      setError(err?.message || "Could not make the PDF. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 rounded-md border border-dashed p-2" data-testid="scan-document">
      <input ref={inputRef} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={addPhotos} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" className="max-md:min-h-11" disabled={disabled || busy || pages.length >= SCAN_MAX_PAGES} onClick={() => inputRef.current?.click()}>
          <Camera className="w-4 h-4 mr-1" />{pages.length ? "Add another page" : "Scan with phone"}
        </Button>
        {pages.length > 0 && (
          <>
            <Button type="button" size="sm" className="max-md:min-h-11" disabled={disabled || busy} onClick={finish}>
              {busy ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : null}Use {pages.length} page{pages.length === 1 ? "" : "s"} as PDF
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={clearAll}>Start over</Button>
          </>
        )}
      </div>
      {pages.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {pages.map((p, i) => (
            <div key={p.url} className="relative">
              <img src={p.url} alt={`Page ${i + 1}`} className="h-16 w-12 rounded border object-cover" />
              <span className="absolute bottom-0 left-0 rounded-tr bg-black/60 px-1 text-[10px] text-white">{i + 1}</span>
              <button type="button" aria-label={`Remove page ${i + 1}`} className="absolute -right-1 -top-1 rounded-full bg-white border p-0.5" onClick={() => removePage(i)}><X className="w-3 h-3" /></button>
            </div>
          ))}
        </div>
      )}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      <p className="mt-1 text-[11px] text-muted-foreground">One photo per page, in order. The pages are joined into one PDF on this device.</p>
    </div>
  );
}
