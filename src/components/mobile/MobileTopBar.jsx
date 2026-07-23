import { Menu, Bell } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import GlobalSearchBar from "@/components/search/GlobalSearchBar";
import ThemeToggle from "@/components/ThemeToggle";
import AlertBadge from "@/components/AlertBadge";
import { useMobileDrawer } from "@/contexts/MobileDrawerContext";
import { useMobileTitleValue } from "@/contexts/MobileTitleContext";

// Sticky top bar for the mobile shell.
// Height 56px + env(safe-area-inset-top). Layout reserves this region.
// Left: hamburger (opens MobileDrawer).
// Center: page title from MobileTitleContext (set by individual pages via useMobileTitle).
// Right: GlobalSearchBar (renders its mobile-icon variant at <md, opening a full-screen overlay)
//        + notifications bell linking to /alerts with an AlertBadge dot.
export default function MobileTopBar() {
  const { openDrawer } = useMobileDrawer();
  const title = useMobileTitleValue();

  return (
    <header
      className="sticky top-0 z-40 bg-card border-b border-border"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <div className="h-14 flex items-center px-2 gap-1">
        <Button
          variant="ghost"
          size="icon"
          onClick={openDrawer}
          aria-label="Open navigation"
          className="h-11 w-11"
        >
          <Menu className="w-5 h-5" />
        </Button>

        <h1 className="flex-1 text-base font-semibold text-foreground truncate px-1">
          {title}
        </h1>

        <GlobalSearchBar />

        <ThemeToggle className="h-11 w-11" />

        <Link
          to="/alerts"
          aria-label="Alerts"
          className="relative inline-flex items-center justify-center h-11 w-11 rounded-md text-foreground hover:bg-accent transition-colors"
        >
          <Bell className="w-5 h-5" />
          <span className="absolute top-1 right-1 flex items-center">
            <AlertBadge category={null} />
          </span>
        </Link>
      </div>
    </header>
  );
}
