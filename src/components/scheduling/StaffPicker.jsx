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
  const selected = staffList.find((s) => s.id === value) || null;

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
            <CommandGroup heading="Active staff">
              {staffList.map((s) => (
                <CommandItem
                  key={s.id}
                  // include aka + role in the searchable value string
                  value={`${s.name} ${s.aka?.join(" ") || ""} ${s.role || ""} ${s.id}`}
                  onSelect={() => {
                    onSelect(s);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={`mr-2 h-4 w-4 ${s.id === value ? "opacity-100" : "opacity-0"}`}
                  />
                  <div className="flex flex-col">
                    <span>{s.name}</span>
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
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
