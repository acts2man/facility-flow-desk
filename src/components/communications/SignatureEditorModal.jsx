import React, { useEffect, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { X, Loader2 } from "lucide-react";
import RichTextToolbar from "@/components/communications/composer/RichTextToolbar";

/**
 * SignatureEditorModal — write/format and save the per-user email signature.
 *
 * Themed to match the composer: fixed overlay + dark scrim; panel uses bg-card,
 * a hairline border (var(--comms-hairline)), soft depth (var(--comms-elev)), a
 * 1px ambient sheen (var(--comms-ambient)) on top, rounded corners. The passed
 * `themeClass` is applied to the modal ROOT so it themes correctly even though
 * it renders outside the page's .comms-theme wrapper.
 *
 * Engine matches the composers: the shared RichTextToolbar drives a
 * contentEditable via document.execCommand. Save reads innerHTML and persists
 * through the updateUserSignature route. Empty content is allowed (clears it).
 *
 * Props: open, onClose, themeClass, initialHtml, onSaved(html)
 */
export default function SignatureEditorModal({ open, onClose, themeClass = "", initialHtml = "", onSaved }) {
  const editorRef = useRef(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Seed the editor from the saved signature each time the modal opens.
  useEffect(() => {
    if (!open) return;
    setError("");
    setSaving(false);
    if (editorRef.current) editorRef.current.innerHTML = initialHtml || "";
  }, [open, initialHtml]);

  // Close on Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape" && !saving) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, saving, onClose]);

  if (!open) return null;

  const execCmd = (cmd, value) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false, value);
  };

  async function handleSave() {
    if (saving) return;
    const html = editorRef.current?.innerHTML ?? "";
    setSaving(true);
    setError("");
    try {
      await base44.functions.invoke("updateUserSignature", { html });
      onSaved?.(html);
      onClose();
    } catch (err) {
      setSaving(false);
      setError(err?.message || "Could not save signature. Please try again.");
    }
  }

  return (
    <div
      className={themeClass}
      style={{
        position: "fixed", inset: 0, zIndex: 9999,
        background: "rgba(0,0,0,0.55)",
        display: "flex", alignItems: "center", justifyContent: "center",
      }}
      onClick={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}
    >
      <div
        role="dialog"
        aria-label="Email signature"
        style={{
          background: "hsl(var(--card))",
          color: "hsl(var(--foreground))",
          borderRadius: "0.75rem",
          border: "1px solid var(--comms-hairline, hsl(var(--border)))",
          boxShadow: "var(--comms-elev, 0 20px 60px rgba(0,0,0,0.25))",
          width: "620px", maxWidth: "95vw", maxHeight: "90vh",
          display: "flex", flexDirection: "column", overflow: "hidden",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Ambient sheen */}
        <div aria-hidden style={{ height: "1px", flexShrink: 0, background: "var(--comms-ambient)" }} />

        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-border shrink-0">
          <div className="min-w-0">
            <h2 className="comms-display m-0 text-base font-bold text-foreground">Email signature</h2>
            <p className="mt-0.5 mb-0 text-[12px] text-muted-foreground">
              Added to the bottom of new emails and replies.
            </p>
          </div>
          <button
            onClick={() => { if (!saving) onClose(); }}
            aria-label="Close"
            className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60
              transition-colors duration-150 motion-reduce:transition-none shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Toolbar */}
        <RichTextToolbar onExec={execCmd} />

        {/* Editor */}
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          data-placeholder="Write your signature…"
          className="signature-editor-body"
          style={{
            minHeight: "180px", maxHeight: "320px", overflowY: "auto",
            padding: "0.875rem 1rem",
            fontSize: "0.875rem", lineHeight: "1.6",
            color: "hsl(var(--foreground))",
            background: "hsl(var(--background))",
            outline: "none",
          }}
        />
        <style>{`
          .signature-editor-body:empty:before {
            content: attr(data-placeholder);
            color: hsl(var(--muted-foreground));
            pointer-events: none;
          }
        `}</style>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-border bg-muted/15 shrink-0">
          <span className="text-[12px] text-destructive truncate">{error}</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => { if (!saving) onClose(); }}
              className="px-3.5 py-2 rounded-md border border-border bg-transparent text-sm text-foreground
                hover:bg-muted/60 transition-colors duration-150 motion-reduce:transition-none cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className={`inline-flex items-center justify-center gap-2 min-w-[96px] min-h-[40px] px-5 rounded-md border-none
                bg-primary text-primary-foreground text-sm font-semibold
                transition-[opacity,box-shadow] duration-150 motion-reduce:transition-none
                ${saving ? "opacity-60 cursor-not-allowed" : "cursor-pointer hover:[box-shadow:var(--comms-glow-gold)]"}`}
            >
              {saving
                ? <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" />
                : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
