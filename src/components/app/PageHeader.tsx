import type { ReactNode } from "react";
import { Search } from "lucide-react";

export function PageHeader({
  title,
  subtitle,
  actions,
  showSearch = true,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  showSearch?: boolean;
}) {
  return (
    <div className="mb-6 flex items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      <div className="flex items-center gap-2">
        {showSearch && (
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
        )}
        {actions}
      </div>
    </div>
  );
}

export function PlaceholderCard({ title }: { title: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-10 text-sm text-muted-foreground shadow-sm">
      {title} — coming soon.
    </div>
  );
}
