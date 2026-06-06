import React from "react";
import {
  Bold, Italic, Underline,
  List, ListOrdered,
  Quote, Code, Link as LinkIcon,
} from "lucide-react";

/**
 * RichTextToolbar — the top-of-composer formatting strip.
 *
 * Theme-aware via the existing shadcn CSS variables (`hsl(var(--foreground))`,
 * `hsl(var(--muted))`, etc.) — flips automatically when the user toggles
 * light/dark.
 *
 * Buttons are organized into three groups with subtle vertical dividers:
 *   A. Text formatting: Bold, Italic, Underline
 *   B. Lists: Bullet, Numbered
 *   C. Insert: Quote (blockquote), Code (preformatted block), Link
 *
 * Each button calls `onExec(commandName, value?)` which the parent maps to
 * `document.execCommand` against its contentEditable. The parent owns the
 * editor reference; this component is purely presentational.
 *
 * For the Link button, the parent is responsible for prompting the user
 * for a URL — we just signal "link requested" via `onExec("createLink")`
 * with no value, and the parent shows the prompt before calling execCommand.
 *
 * `onMouseDown` (not `onClick`) is used to avoid stealing focus from the
 * contentEditable, which would cause document.execCommand to no-op.
 */
export default function RichTextToolbar({ onExec, onLinkRequested }) {
  return (
    <div
      role="toolbar"
      aria-label="Text formatting"
      style={{
        display: "flex", alignItems: "center", gap: "0.125rem",
        padding: "0.25rem 0.5rem",
        borderBottom: "1px solid hsl(var(--border)/0.6)",
      }}
    >
      <ToolbarBtn ariaLabel="Bold" title="Bold (⌘B)" onMouseDown={() => onExec("bold")}>
        <Bold style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Italic" title="Italic (⌘I)" onMouseDown={() => onExec("italic")}>
        <Italic style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Underline" title="Underline (⌘U)" onMouseDown={() => onExec("underline")}>
        <Underline style={iconStyle} />
      </ToolbarBtn>

      <Divider />

      <ToolbarBtn ariaLabel="Bullet list" title="Bullet list" onMouseDown={() => onExec("insertUnorderedList")}>
        <List style={iconStyle} />
      </ToolbarBtn>
      <ToolbarBtn ariaLabel="Numbered list" title="Numbered list" onMouseDown={() => onExec("insertOrderedList")}>
        <ListOrdered style={iconStyle} />
      </ToolbarBtn>

      <Divider />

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
            // Parent decides how to prompt (modal, inline input, etc.)
            onLinkRequested();
          } else {
            const url = window.prompt("Link URL:");
            if (url) onExec("createLink", url);
          }
        }}
      >
        <LinkIcon style={iconStyle} />
      </ToolbarBtn>
    </div>
  );
}

const iconStyle = { width: "1rem", height: "1rem" };

function Divider() {
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      style={{
        display: "inline-block",
        width: "1px",
        height: "0.875rem",
        background: "hsl(var(--border))",
        margin: "0 0.25rem",
      }}
    />
  );
}

function ToolbarBtn({ children, ariaLabel, title, onMouseDown }) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      title={title}
      // onMouseDown + preventDefault so the contentEditable's selection
      // isn't lost before execCommand runs. onClick would lose focus first.
      onMouseDown={(e) => { e.preventDefault(); onMouseDown(); }}
      style={{
        width: "32px", height: "32px",
        display: "flex", alignItems: "center", justifyContent: "center",
        padding: 0,
        background: "transparent",
        border: "none",
        borderRadius: "0.375rem",
        color: "hsl(var(--muted-foreground))",
        cursor: "pointer",
        transition: "background 120ms ease, color 120ms ease",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = "hsl(var(--muted)/0.6)";
        e.currentTarget.style.color = "hsl(var(--foreground))";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = "transparent";
        e.currentTarget.style.color = "hsl(var(--muted-foreground))";
      }}
    >
      {children}
    </button>
  );
}
