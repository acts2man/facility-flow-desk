import React from "react";
import { ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import { TableHead } from "@/components/ui/table";

/**
 * A table header you can click to sort. Use with `useTableSort` from
 * "@/lib/tableSort":
 *   <SortableHead id="balance" sort={sort} onSort={toggle} className="text-right">Balance</SortableHead>
 */
export default function SortableHead({ id, sort, onSort, className = "", children, ...rest }) {
  const active = sort?.key === id;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead
      className={className}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      {...rest}
    >
      <button
        type="button"
        onClick={() => onSort(id)}
        className={`inline-flex items-center gap-1 select-none hover:text-foreground ${className.includes("text-right") ? "flex-row-reverse" : ""}`}
      >
        <span>{children}</span>
        <Icon className={`w-3 h-3 ${active ? "text-primary" : "opacity-40"}`} />
      </button>
    </TableHead>
  );
}
