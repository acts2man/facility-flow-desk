import { Search } from "lucide-react";

export function Topbar() {
  const name = "Nina Johnson";
  const initials = name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <header className="sticky top-0 z-20 flex h-[72px] items-center justify-between gap-6 border-b border-slate-200 bg-white px-8">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
          {initials}
        </div>
        <div className="leading-tight">
          <div className="text-[18px] font-semibold text-foreground">
            Welcome back, {name}!
          </div>
          <div className="text-xs text-muted-foreground">
            Here's what's happening with your care homes today.
          </div>
        </div>
      </div>
      <div className="relative w-[400px] max-w-full">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          placeholder="Search residents, pages..."
          className="h-9 w-full rounded-md border border-slate-200 bg-white pl-9 pr-14 text-sm shadow-sm outline-none placeholder:text-muted-foreground focus:border-primary"
        />
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          Ctrl K
        </span>
      </div>
    </header>
  );
}