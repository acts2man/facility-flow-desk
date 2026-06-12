import React, { useEffect, useRef, useState } from "react";
import {
  Bold, Italic, Underline, Strikethrough,
  List, ListOrdered,
  Quote, Code, Link as LinkIcon,
  AlignLeft, AlignCenter, AlignRight,
  Baseline, Highlighter, RemoveFormatting, Heading, ChevronDown,
} from "lucide-react";

/**
 * RichTextToolbar — the composer's formatting strip.
 *
 * Engine is unchanged: every control routes through `onExec(cmd, value?)`, which
 * the parent maps to `document.execCommand(cmd, false, value)` against its
 * contentEditable. This component is purely presentational.
 *
 * SELECTION PRESERVATION (critical): every interactive element — buttons,
 * dropdown/popover triggers, and swatches — uses `onMouseDown` with
 * `preventDefault()` so clicking the toolbar never blurs the contentEditable
 * and loses the user's selection (which would make execCommand a no-op).
 *
 * Theming: token icon buttons + INLINE popovers (absolutely positioned within
 * the toolbar, NOT Radix portals) so they inherit the composer's scoped
 * .comms-dark/.comms-light theme instead of rendering in the global palette.
 */

const BRAND_GOLD = "#d4a23b";

// Content colors (applied to the email body, not UI chrome) — fixed hex by design.
const TEXT_COLORS = [
  "#1F2937", "#64748B", "#DC2626", "#EA580C",
  BRAND_GOLD, "#16A34A", "#2563EB", "#7C3AED",
];
const HIGHLIGHT_COLORS = [
  "#FEF08A", "#BBF7D0", "#BFDBFE", "#FBCFE8", "#FED7AA", "#FDE9C8",
];

const iconStyle = { width: "1rem", height: "1rem" };

function Divider() {
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      style={{
        display: "inline-block", width: "1px", height: "0.875rem",
        background: "hsl(var(--border))", margin: "0 0.25rem", flexShrink: 0,
      }}
    />
  );
}

// Shared token icon button. `active` paints the gold accent state.
function ToolbarBtn({ children, ariaLabel, title, onMouseDown, active = false }) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={active}
      title={title}
      // onMouseDown + preventDefault so the contentEditable selection isn't lost.
      onMouseDown={(e) => { e.preventDefault(); onMouseDown(); }}
      style={{
        width: "32px", height: "32px", flexShrink: 0,
        display: "flex", alignItems: "center", justifyContent: "center",
        padding: 0, border: "none", borderRadius: "0.375rem", cursor: "pointer",
        background: active ? "hsl(var(--primary)/0.15)" : "transparent",
        color: active ? "hsl(var(--primary))" : "hsl(var(--muted-foreground))",
        transition: "background 120ms ease, color 120ms ease",
      }}
      onMouseEnter={(e) => {
        if (active) return;
        e.currentTarget.style.background = "hsl(var(--muted)/0.6)";
        e.currentTarget.style.color = "hsl(var(--foreground))";
      }}
      onMouseLeave={(e) => {
        if (active) return;
        e.currentTarget.style.background = "transparent";
        e.currentTarget.style.color = "hsl(var(--muted-foreground))";
      }}
    >
      {children}
    </button>
  );
}

// Inline (non-portaled) popover anchored to its trigger. Closes on
// outside-click and Escape. Trigger + content preserve the editor selection.
function InlinePopover({ ariaLabel, title, trigger, children }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={wrapRef} style={{ position: "relative", display: "inline-flex" }}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="true"
        aria-expanded={open}
        title={title}
        onMouseDown={(e) => { e.preventDefault(); setOpen(o => !o); }}
        style={{
          height: "32px", flexShrink: 0,
          display: "flex", alignItems: "center", gap: "0.125rem",
          padding: "0 0.25rem", border: "none", borderRadius: "0.375rem", cursor: "pointer",
          background: open ? "hsl(var(--muted)/0.6)" : "transparent",
          color: open ? "hsl(var(--foreground))" : "hsl(var(--muted-foreground))",
          transition: "background 120ms ease, color 120ms ease",
        }}
        onMouseEnter={(e) => { if (!open) { e.currentTarget.style.background = "hsl(var(--muted)/0.6)"; e.currentTarget.style.color = "hsl(var(--foreground))"; } }}
        onMouseLeave={(e) => { if (!open) { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "hsl(var(--muted-foreground))"; } }}
      >
        {trigger}
        <ChevronDown style={{ width: "0.75rem", height: "0.75rem" }} />
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: "absolute", top: "calc(100% + 4px)", left: 0, zIndex: 60,
            background: "hsl(var(--popover))",
            color: "hsl(var(--popover-foreground))",
            border: "1px solid var(--comms-hairline, hsl(var(--border)))",
            borderRadius: "0.5rem",
            boxShadow: "var(--comms-elev, 0 8px 24px rgba(0,0,0,0.18))",
            padding: "0.375rem",
          }}
          // Apply-then-close: child handlers do the work; closing here keeps it tidy.
          onClick={() => setOpen(false)}
        >
          {children}
        </div>
      )}
    </span>
  );
}

// A clickable color square that preserves selection.
function Swatch({ color, onPick }) {
  return (
    <button
      type="button"
      title={color}
      aria-label={`Color ${color}`}
      onMouseDown={(e) => { e.preventDefault(); onPick(color); }}
      style={{
        width: "20px", height: "20px", borderRadius: "0.3rem",
        border: "1px solid hsl(var(--border))", background: color, cursor: "pointer",
        padding: 0,
      }}
    />
  );
}

// A text row inside the text-style dropdown.
function MenuRow({ label, onMouseDown, style }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => { e.preventDefault(); onMouseDown(); }}
      style={{
        display: "block", width: "100%", textAlign: "left",
        padding: "0.3rem 0.6rem", border: "none", background: "transparent",
        color: "hsl(var(--popover-foreground))", cursor: "pointer",
        borderRadius: "0.375rem", fontSize: "0.8125rem", whiteSpace: "nowrap",
        ...style,
      }}
      onMouseEnter={(e) => e.currentTarget.style.background = "hsl(var(--muted)/0.6)"}
      onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
    >
      {label}
    </button>
  );
}

export default function RichTextToolbar({ onExec, onLinkRequested }) {
  // Best-effort active state for toggle controls, refreshed on selection change.
  const [active, setActive] = useState({});
  useEffect(() => {
    const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
    const update = () => setActive({
      bold: q("bold"), italic: q("italic"), underline: q("underline"),
      strikeThrough: q("strikeThrough"),
      insertUnorderedList: q("insertUnorderedList"), insertOrderedList: q("insertOrderedList"),
      justifyLeft: q("justifyLeft"), justifyCenter: q("justifyCenter"), justifyRight: q("justifyRight"),
    });
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);

  function pickHighlight(hex) {
    // hiliteColor is the standard; some engines only honor backColor.
    onExec("hiliteColor", hex);
    onExec("backColor", hex);
  }

  function clearFormatting() {
    onExec("removeFormat");
    onExec("unlink");
  }

  return (
    <div
      role="toolbar"
      aria-label="Text formatting"
      style={{
        display: "flex", alignItems: "center", gap: "0.125rem", flexWrap: "wrap",
        padding: "0.25rem 0.5rem",
        borderBottom: "1px solid hsl(var(--border)/0.6)",
      }}
    >
      {/* Text style */}
      <InlinePopover ariaLabel="Text style" title="Text style" trigger={<Heading style={iconStyle} />}>
        <MenuRow label="Normal text" onMouseDown={() => onExec("formatBlock", "P")} />
        <MenuRow label="Heading" style={{ fontSize: "1.05rem", fontWeight: 700 }} onMouseDown={() => onExec("formatBlock", "H2")} />
        <MenuRow label="Subheading" style={{ fontSize: "0.9rem", fontWeight: 600 }} onMouseDown={() => onExec("formatBlock", "H3")} />
      </InlinePopover>

      <Divider />

      {/* Inline formatting */}
      <ToolbarBtn ariaLabel="Bold" title="Bold (⌘B)" active={active.bold} onMouseDown={() => onExec("bold")}>
        <Bold style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Italic" title="Italic (⌘I)" active={active.italic} onMouseDown={() => onExec("italic")}>
        <Italic style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Underline" title="Underline (⌘U)" active={active.underline} onMouseDown={() => onExec("underline")}>
        <Underline style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Strikethrough" title="Strikethrough" active={active.strikeThrough} onMouseDown={() => onExec("strikeThrough")}>
        <Strikethrough style={iconStyle} />
      </ToolbarBtn>

      <Divider />

      {/* Color + highlight */}
      <InlinePopover ariaLabel="Text color" title="Text color" trigger={<Baseline style={iconStyle} />}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 20px)", gap: "0.375rem" }}>
          {TEXT_COLORS.map(c => <Swatch key={c} color={c} onPick={(hex) => onExec("foreColor", hex)} />)}
        </div>
      </InlinePopover>
      <InlinePopover ariaLabel="Highlight" title="Highlight" trigger={<Highlighter style={iconStyle} />}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 20px)", gap: "0.375rem" }}>
          {HIGHLIGHT_COLORS.map(c => <Swatch key={c} color={c} onPick={pickHighlight} />)}
        </div>
      </InlinePopover>

      <Divider />

      {/* Lists */}
      <ToolbarBtn ariaLabel="Bullet list" title="Bullet list" active={active.insertUnorderedList} onMouseDown={() => onExec("insertUnorderedList")}>
        <List style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Numbered list" title="Numbered list" active={active.insertOrderedList} onMouseDown={() => onExec("insertOrderedList")}>
        <ListOrdered style={iconStyle} />
      </ToolbarBtn>

      <Divider />

      {/* Alignment */}
      <ToolbarBtn ariaLabel="Align left" title="Align left" active={active.justifyLeft} onMouseDown={() => onExec("justifyLeft")}>
        <AlignLeft style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Align center" title="Align center" active={active.justifyCenter} onMouseDown={() => onExec("justifyCenter")}>
        <AlignCenter style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Align right" title="Align right" active={active.justifyRight} onMouseDown={() => onExec("justifyRight")}>
        <AlignRight style={iconStyle} />
      </ToolbarBtn>

      <Divider />

      {/* Insert */}
      <ToolbarBtn ariaLabel="Quote" title="Quote" onMouseDown={() => onExec("formatBlock", "BLOCKQUOTE")}>
        <Quote style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Code block" title="Code block" onMouseDown={() => onExec("formatBlock", "PRE")}>
        <Code style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn
        ariaLabel="Insert link"
        title="Insert link"
        onMouseDown={() => {
          if (onLinkRequested) {
            onLinkRequested();
          } else {
            const url = window.prompt("Link URL:");
            if (url) onExec("createLink", url);
          }
        }}
      >
        <LinkIcon style={iconStyle} />
      </ToolbarBtn>

      <Divider />

      {/* Clear formatting */}
      <ToolbarBtn ariaLabel="Clear formatting" title="Clear formatting" onMouseDown={clearFormatting}>
        <RemoveFormatting style={iconStyle} />
      </ToolbarBtn>
    </div>
  );
}
