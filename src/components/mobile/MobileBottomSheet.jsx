import { Sheet, SheetContent } from "@/components/ui/sheet";
import { BLOCK_OUTSIDE_CLOSE } from "@/components/common/DiscardGuard";

// Standard mobile bottom-sheet chrome. Wraps the shadcn `Sheet side="bottom"`
// with consistent header / scrollable body / footer regions used across
// Phase 4-6 sheets (CareNoteComposer, ReserveBedSheet, CodeTransactionSheet).
//
// Layout:
//   ┌─────────────────────────────────────┐
//   │ HEADER  (eyebrow + title + subtitle)│
//   ├─────────────────────────────────────┤
//   │ BODY    (children, scrollable)      │
//   ├─────────────────────────────────────┤
//   │ FOOTER  (footer prop, optional)     │
//   └─────────────────────────────────────┘
//
// Sheet handles backdrop, focus trap, Esc-to-close. We add:
//   - rounded-t-2xl + max-h-[90vh]
//   - env(safe-area-inset-bottom) padding so the footer clears the home indicator
//   - eyebrow (small uppercase label), title (semibold), subtitle (muted)
//
// @param {object} props
// @param {boolean} props.open
// @param {(open: boolean) => void} props.onOpenChange
// @param {string} [props.eyebrow]
// @param {any}    props.title
// @param {any}    [props.subtitle]
// @param {any}    [props.footer]   rendered in the sticky footer region
// @param {any}    [props.children] body content (scrolls)
// @param {string} [props.maxHeight] optional Tailwind max-h override (default max-h-[90vh])
// @param {boolean} [props.blockOutsideClose] when true, a tap outside the sheet and the Escape key do NOT close it; only the X
//        (and any Cancel button the caller draws) does. Off by default, so every other sheet behaves as before.
export default function MobileBottomSheet({
  open,
  onOpenChange,
  eyebrow = null,
  title,
  subtitle = null,
  footer = null,
  children = null,
  maxHeight = "max-h-[90vh]",
  blockOutsideClose = false,
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className={`p-0 ${maxHeight} rounded-t-2xl flex flex-col gap-0`}
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        {...(blockOutsideClose ? BLOCK_OUTSIDE_CLOSE : {})}
      >
        <div className="px-5 pt-4 pb-2 border-b border-border">
          {eyebrow ? (
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{eyebrow}</p>
          ) : null}
          <h2 className={`text-sm font-semibold text-foreground ${eyebrow ? "mt-0.5" : ""} truncate`}>
            {title}
          </h2>
          {subtitle ? (
            <p className="text-xs text-muted-foreground mt-0.5 truncate">{subtitle}</p>
          ) : null}
        </div>

        <div className="flex-1 overflow-y-auto mobile-scroll px-5 py-4">
          {children}
        </div>

        {footer ? (
          <div className="px-5 py-3 border-t border-border flex items-center gap-3">
            {footer}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
