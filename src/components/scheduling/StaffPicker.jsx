import React, { useState } from "react";
import { Check, ChevronsUpDown, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from "@/components/ui/command";

/**
 * Searchable staff picker. Searches over name + aka_names. Passing
 * allowUnassign shows an "Unassign" row that calls onSelect(null).
 */
export default function StaffPicker({
  staffList = [],
  value,
  onSelect,
  disabled,
  placeholder = "Select staff…",
  allowUnassign = true,
}) {
  const [open, setOpen] = useState(false);
  // The current assignee (may resolve to a flagged staff member on a pre-existing
  // row) still labels the trigger, but DO NOT REHIRE staff are removed from the
  // selectable list so they can never be newly assigned from this picker.
  const selected = staffList.find((s) => s.id === value) || null;
  const selectableStaff = staffList.filter((s) => !s.do_not_rehire);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className="w-full justify-between font-normal"
        >
          <span className="truncate">{selected ? selected.name : placeholder}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[280px] p-0" align="start">
        <Command
          filter={(val, search) => (val.toLowerCase().includes(search.toLowerCase()) ? 1 : 0)}
        >
          <CommandInput placeholder="Search name or aka…" />
          <CommandList>
            <CommandEmpty>No staff found.</CommandEmpty>
            {allowUnassign && (
              <CommandGroup>
                <CommandItem
                  value="__unassign__ unassign clear"
                  onSelect={() => {
                    onSelect(null);
                    setOpen(false);
                  }}
                >
                  <UserX className="mr-2 h-4 w-4 text-muted-foreground" />
                  Unassign
                </CommandItem>
              </CommandGroup>
            )}
            <CommandGroup heading="Staff">
              {selectableStaff.map((s) => {
                // BUILD 7 — inactive staff remain selectable (they can still be
                // scheduled) but are clearly flagged red with an "inactive" tag.
                const inactive = !!(s.status && s.status !== "active");
                return (
                  <CommandItem
                    key={s.id}
                    // include aka + role + status in the searchable value string
                    value={`${s.name} ${s.aka?.join(" ") || ""} ${s.role || ""} ${inactive ? "inactive" : ""} ${s.id}`}
                    onSelect={() => {
                      onSelect(s);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={`mr-2 h-4 w-4 ${s.id === value ? "opacity-100" : "opacity-0"}`}
                    />
                    <div className="flex flex-col">
                      <span className={inactive ? "flex items-center gap-1 text-red-600 dark:text-red-400" : ""}>
                        {s.name}
                        {inactive && (
                          <span className="rounded bg-red-600 px-1 py-0.5 text-[9px] font-semibold uppercase leading-none text-white">
                            inactive
                          </span>
                        )}
                      </span>
                      {s.aka?.length > 0 && (
                        <span className="text-xs text-muted-foreground">
                          aka {s.aka.join(", ")}
                        </span>
                      )}
                    </div>
                    {s.role && (
                      <span className="ml-auto text-xs text-muted-foreground">{s.role}</span>
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
