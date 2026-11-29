import React, { useRef, useMemo } from "react";
import ReactQuill from "react-quill";

// Inline images are OFF (owner decision 2026-11-28, storage lockdown stage 6). An image pasted into the body as
// <img src="https://…/object/public/communication-attachments/…"> is a permanent public link inside a sent email, and
// that bucket is going private; a signed link expires in an hour, long before a recipient opens the message. Attach
// the image as a file instead (the paperclip / image buttons in the composer attach it as an attachment). To turn
// inline images back on, give them their own public bucket or send them as cid: attachments first.
// Quill toolbar configuration — full featured, minus "image"
export const TOOLBAR_OPTIONS = [
  [{ header: [1, 2, 3, false] }],
  ["bold", "italic", "underline", "strike"],
  [{ color: [] }, { background: [] }],
  [{ list: "ordered" }, { list: "bullet" }],
  [{ indent: "-1" }, { indent: "+1" }],
  [{ align: [] }],
  ["blockquote", "code-block"],
  ["link"],
  ["clean"],
];

// No "image" format: Quill drops an image embed (pasted, dropped or typed as HTML) instead of keeping it.
export const QUILL_FORMATS = [
  "header", "bold", "italic", "underline", "strike",
  "color", "background",
  "list", "bullet", "indent",
  "align",
  "blockquote", "code-block",
  "link",
];

export default function RichEmailEditor({ value, onChange, placeholder = "Write your message..." }) {
  const quillRef = useRef(null);

  const modules = React.useMemo(() => ({
    toolbar: { container: TOOLBAR_OPTIONS },
    clipboard: { matchVisual: false },
  }), []);

  return (
    <div className="rich-email-editor">
      <style>{`
        .rich-email-editor .ql-container {
          font-size: 0.875rem;
          font-family: var(--font-sans, system-ui, sans-serif);
          border: none !important;
          min-height: 200px;
        }
        .rich-email-editor .ql-toolbar {
          border: none !important;
          border-bottom: 1px solid hsl(var(--border) / 0.6) !important;
          background: hsl(var(--muted) / 0.3);
          padding: 0.375rem 0.5rem;
          flex-wrap: wrap;
        }
        .rich-email-editor .ql-toolbar .ql-formats {
          margin-right: 0.375rem;
        }
        .rich-email-editor .ql-toolbar button,
        .rich-email-editor .ql-toolbar .ql-picker-label {
          color: hsl(var(--muted-foreground)) !important;
        }
        .rich-email-editor .ql-toolbar button:hover,
        .rich-email-editor .ql-toolbar button.ql-active,
        .rich-email-editor .ql-toolbar .ql-picker-label:hover {
          color: hsl(var(--foreground)) !important;
        }
        .rich-email-editor .ql-toolbar button svg .ql-stroke {
          stroke: hsl(var(--muted-foreground));
        }
        .rich-email-editor .ql-toolbar button:hover svg .ql-stroke,
        .rich-email-editor .ql-toolbar button.ql-active svg .ql-stroke {
          stroke: hsl(var(--foreground));
        }
        .rich-email-editor .ql-toolbar button svg .ql-fill {
          fill: hsl(var(--muted-foreground));
        }
        .rich-email-editor .ql-toolbar button:hover svg .ql-fill,
        .rich-email-editor .ql-toolbar button.ql-active svg .ql-fill {
          fill: hsl(var(--foreground));
        }
        .rich-email-editor .ql-editor {
          min-height: 200px;
          padding: 0.75rem;
          color: hsl(var(--foreground));
          line-height: 1.6;
        }
        .rich-email-editor .ql-editor.ql-blank::before {
          color: hsl(var(--muted-foreground));
          font-style: normal;
          left: 0.75rem;
        }
        .rich-email-editor .ql-editor p { margin: 0 0 0.25em; }
        .rich-email-editor .ql-editor blockquote {
          border-left: 3px solid hsl(var(--border));
          padding-left: 0.75rem;
          color: hsl(var(--muted-foreground));
          margin: 0.5rem 0;
        }
        .rich-email-editor .ql-editor pre.ql-syntax {
          background: hsl(var(--muted));
          border-radius: 0.375rem;
          padding: 0.75rem;
          font-size: 0.8125rem;
          color: hsl(var(--foreground));
        }
        .rich-email-editor .ql-picker-options {
          background: hsl(var(--card)) !important;
          border: 1px solid hsl(var(--border)) !important;
          border-radius: 0.375rem !important;
          box-shadow: 0 4px 12px rgba(0,0,0,0.12) !important;
          z-index: 9999 !important;
        }
        .rich-email-editor .ql-picker-item { color: hsl(var(--foreground)) !important; }
        .rich-email-editor .ql-tooltip {
          background: hsl(var(--card)) !important;
          border: 1px solid hsl(var(--border)) !important;
          border-radius: 0.375rem !important;
          color: hsl(var(--foreground)) !important;
          box-shadow: 0 4px 12px rgba(0,0,0,0.12) !important;
          z-index: 9999 !important;
        }
        .rich-email-editor .ql-tooltip input[type=text] {
          background: hsl(var(--background)) !important;
          border: 1px solid hsl(var(--border)) !important;
          color: hsl(var(--foreground)) !important;
          border-radius: 0.25rem;
          padding: 0.25rem 0.5rem;
          outline: none;
        }
        .rich-email-editor .ql-tooltip a.ql-action::after { color: hsl(var(--primary)) !important; }
        .rich-email-editor .ql-tooltip a.ql-remove::before { color: hsl(var(--destructive)) !important; }
      `}</style>
      <ReactQuill
        ref={quillRef}
        theme="snow"
        value={value}
        onChange={onChange}
        modules={modules}
        formats={QUILL_FORMATS}
        placeholder={placeholder}
      />
    </div>
  );
}