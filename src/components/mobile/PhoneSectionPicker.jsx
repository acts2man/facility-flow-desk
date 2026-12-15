import * as React from "react";
import { ChevronDown, Check } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

// Phones only. A long row of tabs (a page's sections) does not fit on a phone,
// and a row that swipes sideways hides most of the sections. This shows the
// section you are on as one full-width button; tapping it opens a sheet from
// the bottom with every section as a large tile, and one tap goes there.
//
// items: [{ value, label, disabled? }]; value: the current one; onChange(value).
export default function PhoneSectionPicker({ items, value, onChange, title = "Go to section", className }) {
  const [open, setOpen] = React.useState(false);
  const current = items.find((i) => i.value === value) || items[0];
  const position = Math.max(0, items.findIndex((i) => i.value === current?.value)) + 1;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={`Section: ${typeof current?.label === "string" ? current.label : current?.value}. Tap to choose another section.`}
        className={cn(
          "flex w-full min-h-12 items-center gap-3 rounded-xl border border-border bg-card px-4 py-2 text-left shadow-sm active:bg-accent",
          className,
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Section {position} of {items.length}
          </span>
          <span className="flex min-w-0 items-center gap-2 truncate text-base font-semibold text-foreground">{current?.label}</span>
        </span>
        <ChevronDown className="h-5 w-5 shrink-0 text-muted-foreground" />
      </button>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="px-4 pt-5" onOpenAutoFocus={(e) => e.preventDefault()}>
          <SheetHeader className="mb-3 text-left">
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription className="sr-only">Choose the section to open.</SheetDescription>
          </SheetHeader>
          <div className="grid grid-cols-2 gap-2">
            {items.map((item) => {
              const active = item.value === current?.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  disabled={item.disabled}
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    setOpen(false);
                    if (!active) onChange(item.value);
                  }}
                  className={cn(
                    "flex min-h-12 min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm font-medium transition-colors disabled:opacity-50",
                    "[&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0",
                    active
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border bg-background text-foreground active:bg-accent",
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2 break-words">{item.label}</span>
                  {active ? <Check className="text-primary" /> : null}
                </button>
              );
            })}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
