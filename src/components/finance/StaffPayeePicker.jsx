import React, { useMemo, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { staffRoleLabel } from "@/lib/staffRoles";
import { isInactiveStaff, staffMatchesQuery, staffPayeeName, staffPayeeOptions } from "@/lib/payeeSearch";

export function InactiveTag() {
  return (
    <span className="shrink-0 text-[10px] leading-none px-1.5 py-0.5 rounded border border-border bg-muted text-muted-foreground">
      Inactive
    </span>
  );
}

// Searchable "Staff / Contractor" payee picker for expense coding. Lists ALL
// staff (active first, inactive after, tagged "Inactive") and matches first /
// last / full name, email and aka names. Never filters by status.
// Subtitle = "<role> - <home>" when known; the home comes from `facilities`.
export default function StaffPayeePicker({ value, onChange, staff, facilities = [], invalid = false, className = "" }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const options = useMemo(() => staffPayeeOptions(staff), [staff]);
  const facilityName = useMemo(() => {
    const m = {};
    for (const f of facilities || []) m[f.id] = String(f.name || "").replace(/^#\d+\s*/, "").trim();
    return m;
  }, [facilities]);
  const selected = value ? options.find((s) => s.id === value) : null;

  const pick = (id) => { onChange(id); setOpen(false); setQ(""); };

  const subtitle = (s) => {
    const ids = s.assigned_facility_ids || (s.assigned_facility_id ? [s.assigned_facility_id] : []);
    const home = ids.map((id) => facilityName[id]).find(Boolean);
    return [s.role ? staffRoleLabel(s.role) : s.title, home].filter(Boolean).join(" - ");
  };

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`w-full h-9 flex items-center justify-between gap-2 border rounded-md px-3 text-sm bg-background hover:bg-accent ${invalid ? "border-red-400 ring-1 ring-red-300" : "border-input"} ${className}`}
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <span className={`truncate ${selected ? "" : "text-muted-foreground"}`}>
              {selected ? staffPayeeName(selected) : "None"}
            </span>
            {selected && isInactiveStaff(selected) && <InactiveTag />}
          </span>
          <ChevronDown className="w-4 h-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[var(--radix-popover-trigger-width)] min-w-[260px]" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search name or aka…" value={q} onValueChange={setQ} />
          <CommandList>
            <CommandEmpty>No matches</CommandEmpty>
            <CommandGroup>
              <CommandItem value="__none__" onSelect={() => pick(null)}>
                <Check className={`w-3.5 h-3.5 mr-2 ${!value ? "opacity-100" : "opacity-0"}`} />
                None
              </CommandItem>
              {options.filter((s) => staffMatchesQuery(s, q)).slice(0, 100).map((s) => (
                <CommandItem key={s.id} value={s.id} onSelect={() => pick(s.id)}>
                  <Check className={`w-3.5 h-3.5 mr-2 shrink-0 ${s.id === value ? "opacity-100" : "opacity-0"}`} />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate">{staffPayeeName(s)}</span>
                      {isInactiveStaff(s) && <InactiveTag />}
                    </span>
                    {subtitle(s) && <span className="block text-xs text-muted-foreground truncate">{subtitle(s)}</span>}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
