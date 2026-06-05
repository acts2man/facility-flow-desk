import { useState } from "react";
import { Link, useRouterState, useNavigate } from "@tanstack/react-router";
import { ChevronRight, LogOut } from "lucide-react";
import { navGroups, type NavGroup, type NavItem } from "./nav-config";
import { cn } from "@/lib/utils";
import sscLogo from "@/assets/ssc-logo.png.asset.json";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";

const GOLD = "text-amber-400";

function isItemActive(pathname: string, to: string) {
  if (to === "/") return pathname === "/";
  return pathname === to || pathname.startsWith(to + "/");
}

function NavLink({ item, pathname }: { item: NavItem; pathname: string }) {
  const active = isItemActive(pathname, item.to);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      className={cn(
        "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors",
        active
          ? "bg-white font-medium text-zinc-900 shadow-sm"
          : "text-zinc-400 hover:bg-zinc-900 hover:text-white",
      )}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span className="truncate">{item.label}</span>
    </Link>
  );
}

function GroupBlock({
  group,
  pathname,
  defaultOpen,
}: {
  group: NavGroup;
  pathname: string;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const GroupIcon = group.icon;
  return (
    <div className="mb-1">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 rounded-lg border-b border-white/10 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-zinc-300"
      >
        {GroupIcon && <GroupIcon className="h-3.5 w-3.5" />}
        <span className="flex-1 text-left">{group.label}</span>
        {group.badge && (
          <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
            {group.badge}
          </span>
        )}
        <ChevronRight
          className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-90")}
        />
      </button>
      {open && (
        <ul className="mt-1 flex flex-col gap-0.5 pl-2">
          {group.items.map((item) => (
            <li key={item.to}>
              <NavLink item={item} pathname={pathname} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Sidebar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { user } = useAuth();
  const navigate = useNavigate();
  const standalone = navGroups.filter((g) => !g.label);
  const groups = navGroups.filter((g) => g.label);

  async function handleLogout() {
    await supabase.auth.signOut();
    navigate({ to: "/login", replace: true });
  }

  return (
    <aside className="fixed inset-y-0 left-0 z-30 flex w-64 flex-col border-r border-zinc-900 bg-zinc-950">
      {/* Header / logo */}
      <div className="flex items-center justify-center border-b border-zinc-900 px-4 py-5">
        <img
          src={sscLogo.url}
          alt="Sacramento Senior Care"
          className="h-20 w-auto object-contain"
        />
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto px-2 py-3">
        {standalone.map((g, i) =>
          g.items.map((item) => (
            <div key={item.to + i} className="mb-1 border-b border-white/10 pb-1">
              <NavLink item={item} pathname={pathname} />
            </div>
          )),
        )}
        {groups.map((g, i) => {
          const defaultOpen = g.items.some((it) => isItemActive(pathname, it.to));
          return (
            <GroupBlock key={(g.label ?? "") + i} group={g} pathname={pathname} defaultOpen={defaultOpen} />
          );
        })}
      </nav>

      {/* Footer */}
      <div className="border-t border-zinc-900 px-3 py-3">
        <div className="px-1 pb-2">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">Logged in as</div>
          <div className="mt-0.5 truncate text-sm font-semibold text-white">
            {user?.email ?? "—"}
          </div>
          <div className="text-xs text-zinc-500">Operations Admin</div>
        </div>
        <button
          type="button"
          className="mb-1.5 w-full rounded-md border border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-900 hover:text-white"
        >
          Profile
        </button>
        <button
          type="button"
          onClick={handleLogout}
          className="flex w-full items-center justify-center gap-1.5 rounded-md bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 hover:text-white"
        >
          <LogOut className="h-3.5 w-3.5" />
          Logout
        </button>
      </div>
    </aside>
  );
}
