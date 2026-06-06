import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Command as CommandPrimitive } from "cmdk";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import GlobalSearchDropdown from "./GlobalSearchDropdown";
import { useRecentlyVisited } from "@/hooks/useRecentlyVisited";

const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPod|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");

/**
 * Always-visible header search.
 *
 * Layouts:
 *   - Desktop (md+): the input is rendered inline in the header; the results
 *     dropdown appears as a floating panel directly below it.
 *   - Mobile (<md): only a search icon button shows in the header. Tapping it
 *     opens a full-width overlay containing the input + dropdown.
 *
 * Both paths share the same Command/useGlobalSearch backing so keyboard
 * navigation and RBAC behavior are identical.
 *
 * Keyboard shortcut: Cmd+K (mac) / Ctrl+K (others) opens and focuses the bar.
 */
export default function GlobalSearchBar() {
  const navigate = useNavigate();
  const { recordVisit } = useRecentlyVisited();
  const [query, setQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [mobileOverlayOpen, setMobileOverlayOpen] = useState(false);
  const desktopContainerRef = useRef(null);
  const desktopInputRef = useRef(null);
  const mobileInputRef = useRef(null);

  const reset = useCallback(() => {
    setQuery("");
    setIsOpen(false);
    setMobileOverlayOpen(false);
  }, []);

  const handleSelect = useCallback(
    (path, meta) => {
      reset();
      if (meta?.label && path) {
        recordVisit({ path, label: meta.label, section: meta.section });
      }
      navigate(path);
    },
    [navigate, recordVisit, reset],
  );

  // Cmd+K / Ctrl+K opens and focuses search.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        if (window.matchMedia && window.matchMedia("(max-width: 767px)").matches) {
          setMobileOverlayOpen(true);
          setIsOpen(true);
          setTimeout(() => mobileInputRef.current?.focus(), 0);
        } else {
          setIsOpen(true);
          setTimeout(() => desktopInputRef.current?.focus(), 0);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Click-outside-to-close for the desktop dropdown.
  useEffect(() => {
    if (!isOpen || mobileOverlayOpen) return;
    const onClick = (e) => {
      const el = desktopContainerRef.current;
      if (el && !el.contains(e.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [isOpen, mobileOverlayOpen]);

  // Esc closes the dropdown (and the mobile overlay), but preserves the query
  // so the user can re-open with the same search if they accidentally dismissed.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        setIsOpen(false);
        setMobileOverlayOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen]);

  const shortcutHint = (
    <kbd className="hidden md:inline-flex shrink-0 items-center gap-0.5 rounded border border-input bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground ml-2">
      {isMac ? "⌘" : "Ctrl"}K
    </kbd>
  );

  return (
    <>
      {/* ── Desktop / tablet: inline input ───────────────────────────────── */}
      <div ref={desktopContainerRef} className="hidden md:block relative flex-1 max-w-md">
        <CommandPrimitive
          shouldFilter={false}
          label="Global search"
          className="overflow-visible bg-transparent"
        >
          <div
            className="flex items-center h-9 rounded-md border border-input bg-background px-3 cursor-text focus-within:ring-1 focus-within:ring-ring"
            onClick={() => {
              setIsOpen(true);
              desktopInputRef.current?.focus();
            }}
          >
            <Search className="h-4 w-4 text-muted-foreground shrink-0" />
            <CommandPrimitive.Input
              ref={desktopInputRef}
              value={query}
              onValueChange={(v) => {
                setQuery(v);
                setIsOpen(true);
              }}
              onFocus={() => setIsOpen(true)}
              placeholder="Search residents, pages…"
              className="flex-1 ml-2 h-9 bg-transparent text-sm outline-none placeholder:text-muted-foreground border-0"
              aria-label="Search residents, pages, facilities"
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={(e) => {
                  e.stopPropagation();
                  setQuery("");
                  desktopInputRef.current?.focus();
                }}
                className="ml-2 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              shortcutHint
            )}
          </div>

          {isOpen && (
            <div
              role="listbox"
              className="absolute top-full left-0 right-0 mt-1.5 z-50 rounded-md border border-border bg-popover text-popover-foreground shadow-lg overflow-hidden"
            >
              <GlobalSearchDropdown query={query} isOpen={isOpen} onSelect={handleSelect} />
            </div>
          )}
        </CommandPrimitive>
      </div>

      {/* ── Mobile: collapsed icon trigger ───────────────────────────────── */}
      <Button
        variant="ghost"
        size="icon"
        className="md:hidden"
        aria-label="Open search"
        onClick={() => {
          setMobileOverlayOpen(true);
          setIsOpen(true);
          setTimeout(() => mobileInputRef.current?.focus(), 0);
        }}
      >
        <Search className="w-5 h-5" />
      </Button>

      {/* ── Mobile: full-width overlay ───────────────────────────────────── */}
      {mobileOverlayOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 bg-background/95"
          onClick={(e) => {
            if (e.target === e.currentTarget) reset();
          }}
        >
          <div className="bg-card border-b border-border p-3 flex items-center gap-2">
            <CommandPrimitive
              shouldFilter={false}
              label="Global search"
              className="overflow-visible bg-transparent flex-1"
            >
              <div className="flex items-center h-9 rounded-md border border-input bg-background px-3">
                <Search className="h-4 w-4 text-muted-foreground shrink-0" />
                <CommandPrimitive.Input
                  ref={mobileInputRef}
                  value={query}
                  onValueChange={setQuery}
                  placeholder="Search residents, pages…"
                  className="flex-1 ml-2 h-9 bg-transparent text-sm outline-none placeholder:text-muted-foreground border-0"
                  autoFocus
                />
              </div>
              <div className="mt-2 rounded-md border border-border bg-popover text-popover-foreground shadow-lg overflow-hidden">
                <GlobalSearchDropdown query={query} isOpen={isOpen} onSelect={handleSelect} />
              </div>
            </CommandPrimitive>
            <Button variant="ghost" size="sm" onClick={reset} aria-label="Close search">
              Cancel
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
