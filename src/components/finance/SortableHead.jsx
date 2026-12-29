import React, { useState, useMemo } from "react";
import { ArrowUp, ArrowDown, ArrowUpDown, Filter } from "lucide-react";
import { TableHead } from "@/components/ui/table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

/**
 * A table header you can click to sort, with a small filter menu. Spread the
 * whole `useTableSort` result in:
 *   const t = useTableSort(rows, columns);
 *   <SortableHead id="balance" {...t}>Balance</SortableHead>
 * (the older `sort` / `onSort` props still work and give sort only).
 */
export default function SortableHead({
  id, sort, toggle, onSort, filters, setColumnFilter, optionsFor, canFilter: canFilterFn, className = "", children, ...rest
}) {
  const doSort = toggle || onSort;
  const active = sort?.key === id;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  const canFilter = !!(setColumnFilter && optionsFor) && (!canFilterFn || canFilterFn(id));
  const selected = filters?.[id];
  const filtered = !!(selected && selected.size);
  const right = className.includes("text-right");
  return (
    <TableHead
      className={className}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      {...rest}
    >
      <span className={`inline-flex items-center gap-1 ${right ? "flex-row-reverse" : ""}`}>
        <button type="button" onClick={() => doSort(id)} className="inline-flex items-center gap-1 select-none hover:text-foreground">
          <span>{children}</span>
          <Icon className={`w-3 h-3 ${active ? "text-primary" : "opacity-40"}`} />
        </button>
        {canFilter && (
          <FilterMenu id={id} selected={selected} setColumnFilter={setColumnFilter} optionsFor={optionsFor} filtered={filtered} />
        )}
      </span>
    </TableHead>
  );
}

function FilterMenu({ id, selected, setColumnFilter, optionsFor, filtered }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const options = useMemo(() => (open ? optionsFor(id) : []), [open, optionsFor, id]);
  const shown = options.filter(o => o.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 300);
  const toggleOne = (o) => {
    const next = new Set(selected || []);
    next.has(o) ? next.delete(o) : next.add(o);
    setColumnFilter(id, next);
  };
  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) setQ(""); }}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Filter column" className="inline-flex">
          <Filter className={`w-3 h-3 ${filtered ? "text-primary fill-primary" : "opacity-40 hover:opacity-80"}`} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-2 font-normal">
        <Input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Find a value…" className="h-8 text-xs mb-2" />
        <div className="max-h-56 overflow-y-auto space-y-0.5">
          {shown.length === 0 && <p className="text-xs text-muted-foreground p-1">No values.</p>}
          {shown.map(o => (
            <label key={o} className="flex items-center gap-2 text-xs px-1 py-0.5 rounded hover:bg-accent cursor-pointer">
              <input type="checkbox" className="w-3.5 h-3.5" checked={!!selected?.has(o)} onChange={() => toggleOne(o)} />
              <span className="truncate">{o}</span>
            </label>
          ))}
        </div>
        <div className="flex justify-between mt-2">
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setColumnFilter(id, null)} disabled={!filtered}>Clear</Button>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setOpen(false)}>Done</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
