// Horizontally-scrollable chip row + the chip itself.
//
// Replaces the inline `function Chip(...)` pattern that was duplicated
// across MobileResidents, MobilePipeline, NotesTab, and the resident
// detail tab filter rows. The pattern:
//
//   <div className="-mx-1 px-1 overflow-x-auto mobile-scroll">
//     <div className="flex gap-2 min-w-max">
//       <Chip active={...} onClick={...}>All</Chip>
//       ...
//     </div>
//   </div>
//
// is now:
//
//   <MobileChipRow>
//     <MobileChip active={...} onClick={...}>All</MobileChip>
//     ...
//   </MobileChipRow>
//
// MobileChip preserves a 32px min-height (not 44px) — these aren't standalone
// primary actions, they're inline filter pills next to other content. The
// global 44px rule in mobile.css only applies to `<button>` *not* inside
// dense rows; we keep the chip click target snappy.

// @param {object} props
// @param {boolean} [props.active]
// @param {() => void} [props.onClick]
// @param {any} [props.children]
// @param {string} [props.className]
export function MobileChip({ active = false, onClick, children, className = "" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`h-8 px-3 rounded-full text-xs font-medium border whitespace-nowrap transition-colors ${
        active
          ? "bg-primary text-primary-foreground border-primary"
          : "bg-card text-foreground/80 border-border hover:bg-accent/60"
      } ${className}`}
    >
      {children}
    </button>
  );
}

// @param {object} props
// @param {any} [props.children]
// @param {string} [props.className]
// Chips wrap onto a second line rather than scrolling sideways, so every
// choice is visible. For a long list (every home) use a select instead.
export function MobileChipRow({ children, className = "" }) {
  return (
    <div className={className}>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
