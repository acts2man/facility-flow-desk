import React, { useState, useRef, useEffect, useCallback, Suspense } from "react";
import { Bold, Italic, Smile, Loader2 } from "lucide-react";

// Lazy-load the emoji picker so it (and its emoji data) never lands in the
// initial bundle — it's only fetched the first time a user opens the picker.
const EmojiPicker = React.lazy(() => import("emoji-picker-react"));

/**
 * ComposeToolbar — light markdown formatting for a plain <textarea>.
 *
 * The textarea stays a controlled plain textarea (no contentEditable). This
 * toolbar edits the same string the parent owns:
 *   - Bold / Italic wrap the current selection in ** / * (or insert the markers
 *     with the cursor between them when nothing is selected).
 *   - Emoji inserts the chosen character at the caret via a lazy-loaded picker.
 *
 * Props:
 *   textareaRef — ref to the target <textarea>
 *   value       — current textarea value (controlled by the parent)
 *   onChange(next) — called with the new string
 *   disabled
 */
export default function ComposeToolbar({ textareaRef, value, onChange, disabled = false }) {
  const [showPicker, setShowPicker] = useState(false);
  const pickerWrapRef = useRef(null);
  const emojiBtnRef = useRef(null);

  // Close the picker on outside click / Escape.
  useEffect(() => {
    if (!showPicker) return undefined;
    const onDown = (e) => {
      if (
        pickerWrapRef.current && !pickerWrapRef.current.contains(e.target) &&
        emojiBtnRef.current && !emojiBtnRef.current.contains(e.target)
      ) {
        setShowPicker(false);
      }
    };
    const onKey = (e) => { if (e.key === "Escape") setShowPicker(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showPicker]);

  // Apply a change to the controlled value, then restore the caret/selection on
  // the next frame (after the parent re-renders the textarea with the new value).
  const applyEdit = useCallback((nextValue, selStart, selEnd) => {
    onChange(nextValue);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      try { el.setSelectionRange(selStart, selEnd); } catch { /* noop */ }
    });
  }, [onChange, textareaRef]);

  const wrapSelection = useCallback((marker) => {
    const el = textareaRef.current;
    const val = value ?? el?.value ?? "";
    const start = el ? el.selectionStart : val.length;
    const end = el ? el.selectionEnd : val.length;
    const selected = val.slice(start, end);
    const next = `${val.slice(0, start)}${marker}${selected}${marker}${val.slice(end)}`;
    if (selected) {
      // Keep the same text selected, now inside the markers.
      applyEdit(next, start + marker.length, end + marker.length);
    } else {
      // Nothing selected → drop the caret between the markers.
      const caret = start + marker.length;
      applyEdit(next, caret, caret);
    }
  }, [value, textareaRef, applyEdit]);

  const insertText = useCallback((text) => {
    const el = textareaRef.current;
    const val = value ?? el?.value ?? "";
    const start = el ? el.selectionStart : val.length;
    const end = el ? el.selectionEnd : val.length;
    const next = `${val.slice(0, start)}${text}${val.slice(end)}`;
    const caret = start + text.length;
    applyEdit(next, caret, caret);
  }, [value, textareaRef, applyEdit]);

  const btn =
    "h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground " +
    "hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:pointer-events-none transition-colors";

  return (
    <div className="relative flex items-center gap-0.5">
      <button
        type="button"
        className={btn}
        disabled={disabled}
        title="Bold"
        aria-label="Bold"
        onMouseDown={(e) => e.preventDefault()} /* keep textarea selection */
        onClick={() => wrapSelection("**")}
      >
        <Bold className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        className={btn}
        disabled={disabled}
        title="Italic"
        aria-label="Italic"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => wrapSelection("*")}
      >
        <Italic className="w-3.5 h-3.5" />
      </button>
      <button
        ref={emojiBtnRef}
        type="button"
        className={btn}
        disabled={disabled}
        title="Emoji"
        aria-label="Insert emoji"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setShowPicker((v) => !v)}
      >
        <Smile className="w-3.5 h-3.5" />
      </button>

      {showPicker && (
        <div ref={pickerWrapRef} className="absolute z-50 top-8 left-0">
          <Suspense
            fallback={
              <div className="flex items-center gap-2 rounded-md border border-border bg-background p-3 text-xs text-muted-foreground shadow-md">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading emoji…
              </div>
            }
          >
            <EmojiPicker
              onEmojiClick={(emojiData) => {
                insertText(emojiData?.emoji || "");
                setShowPicker(false);
              }}
              lazyLoadEmojis
              width={320}
              height={360}
              previewConfig={{ showPreview: false }}
              searchDisabled={false}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
