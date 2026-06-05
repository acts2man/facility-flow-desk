import { useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { navGroups, type NavGroup } from "./nav-config";
import { cn } from "@/lib/utils";

function GroupBlock({ group, pathname }: { group: NavGroup; pathname: string }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="mb-1">
      {group.label && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="mt-4 mb-1 flex w-full items-center justify-between px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
        >
          <span>{group.label}</span>
          <ChevronDown
            className={cn("h-3 w-3 transition-transform", !open && "-rotate-90")}
          />
        </button>
      )}
      {open && (
        <ul className="flex flex-col gap-0.5">
          {group.items.map((item) => {
            const active =
              item.to === "/" ? pathname === "/" : pathname === item.to || pathname.startsWith(item.to + "/");
            const Icon = item.icon;
            return (
              <li key={item.to} className="relative">
                {active && (
                  <span className="absolute left-0 top-1 bottom-1 w-[3px] rounded-r-full bg-primary" />
                )}
                <Link
                  to={item.to}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-3 py-1.5 text-sm transition-colors",
                    active
                      ? "bg-accent text-primary font-medium"
                      : "text-slate-700 hover:bg-slate-100",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function Sidebar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return (
    <aside className="fixed inset-y-0 left-0 z-30 flex w-64 flex-col border-r border-slate-200 bg-white">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-slate-200 px-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-[11px] font-bold text-primary-foreground">
          SSC
        </div>
        <div className="text-sm font-semibold tracking-tight text-foreground">
          Sacramento Senior Care
        </div>
      </div>
      <nav className="flex-1 overflow-y-auto px-2 py-2">
        {navGroups.map((g, i) => (
          <GroupBlock key={i} group={g} pathname={pathname} />
        ))}
      </nav>
    </aside>
  );
}
