import React from "react";
import { CommandList, CommandGroup, CommandItem, CommandEmpty } from "@/components/ui/command";
import { Clock, ChevronRight, Loader2 } from "lucide-react";
import SearchResultItem from "./SearchResultItem";
import { useGlobalSearch, useQuickLinks } from "@/hooks/useGlobalSearch";
import { useRecentlyVisited } from "@/hooks/useRecentlyVisited";

export default function GlobalSearchDropdown({ query, isOpen, onSelect }) {
  const { isLoading, groups, queryActive } = useGlobalSearch(query, { enabled: isOpen });
  const { recent } = useRecentlyVisited();
  const quickLinks = useQuickLinks();

  if (!queryActive) {
    return (
      <CommandList className="max-h-[60vh]">
        {recent.length > 0 && (
          <CommandGroup heading="Recently Visited">
            {recent.map((r) => (
              <CommandItem
                key={r.path}
                value={`recent-${r.path}`}
                onSelect={() => onSelect(r.path, { label: r.label, section: r.section })}
                className="cursor-pointer flex items-center gap-3"
              >
                <Clock className="h-4 w-4 text-muted-foreground shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-foreground truncate">{r.label}</div>
                  {r.section ? (
                    <div className="text-xs text-muted-foreground truncate">{r.section}</div>
                  ) : null}
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {quickLinks.length > 0 && (
          <CommandGroup heading="Quick Links">
            {quickLinks.map((q) => (
              <CommandItem
                key={q.path}
                value={`ql-${q.path}`}
                onSelect={() => onSelect(q.path, { label: q.label, section: q.section })}
                className="cursor-pointer flex items-center gap-3"
              >
                <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-foreground truncate">{q.label}</div>
                  {q.section ? (
                    <div className="text-xs text-muted-foreground truncate">{q.section}</div>
                  ) : null}
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {recent.length === 0 && quickLinks.length === 0 && (
          <div className="p-6 text-center text-sm text-muted-foreground">
            Start typing to search residents, pages, and more.
          </div>
        )}
      </CommandList>
    );
  }

  return (
    <CommandList className="max-h-[60vh]">
      {isLoading && groups.length === 0 && (
        <div className="p-6 flex items-center justify-center text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          Searching…
        </div>
      )}
      {!isLoading && groups.length === 0 && (
        <CommandEmpty>No results for &ldquo;{query}&rdquo;</CommandEmpty>
      )}
      {groups.map((g) => (
        <CommandGroup key={g.key} heading={g.label}>
          {g.results.map((r) => (
            <SearchResultItem key={r.id} result={r} groupKey={g.key} onSelect={onSelect} />
          ))}
        </CommandGroup>
      ))}
    </CommandList>
  );
}
