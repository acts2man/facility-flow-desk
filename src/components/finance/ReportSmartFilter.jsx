import React, { useState, useMemo, useRef, useEffect } from "react";
import { Search, X, User, FileText, Building2, CreditCard } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/**
 * Smart search filter for Financial Reports.
 * When user selects a resident, facility and LLC auto-populate.
 * When user selects an invoice, resident + facility + LLC auto-populate.
 */
export default function ReportSmartFilter({
  residents = [],
  facilities = [],
  invoices = [],
  payerAliases = [],
  llcs = [],
  onFilterChange,
  onTextChange,
  textHint = "",
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeFilters, setActiveFilters] = useState([]);
  const inputRef = useRef(null);
  const dropdownRef = useRef(null);

  // Build a flat searchable list of items
  const searchItems = useMemo(() => {
    const items = [];

    residents.forEach(r => {
      const facilityId = r.assigned_facility_id;
      const facility = facilities.find(f => f.id === facilityId);
      items.push({
        type: "resident",
        id: r.id,
        label: `${r.first_name} ${r.last_name}`,
        sub: facility?.name || "No facility",
        icon: "user",
        // Auto-populate these when selected
        filters: {
          resident_id: r.id,
          facility_id: facilityId || null,
          llc_id: r.llc_id || facility?.llc_id || null,
        },
      });
    });

    facilities.forEach(f => {
      items.push({
        type: "facility",
        id: f.id,
        label: f.name,
        sub: llcs.find(l => l.id === f.llc_id)?.name || "",
        icon: "building",
        filters: {
          facility_id: f.id,
          llc_id: f.llc_id || null,
        },
      });
    });

    invoices.forEach(inv => {
      if (!inv.number) return;
      const resident = residents.find(r => r.id === inv.resident_id);
      const facility = facilities.find(f => f.id === inv.facility_id);
      items.push({
        type: "invoice",
        id: inv.id,
        label: inv.number,
        sub: resident ? `${resident.first_name} ${resident.last_name}` : "—",
        icon: "invoice",
        filters: {
          invoice_id: inv.id,
          resident_id: inv.resident_id || null,
          facility_id: inv.facility_id || null,
          llc_id: inv.llc_id || null,
        },
      });
    });

    payerAliases.forEach(p => {
      items.push({
        type: "payer",
        id: p.id,
        label: p.alias,
        sub: p.payer_type || "",
        icon: "payer",
        filters: {
          payer_alias_id: p.id,
          llc_id: p.llc_id || null,
        },
      });
    });

    return items;
  }, [residents, facilities, invoices, payerAliases, llcs]);

  const filtered = useMemo(() => {
    if (!query.trim()) return [];
    const q = query.toLowerCase();
    return searchItems
      .filter(item => item.label.toLowerCase().includes(q) || item.sub.toLowerCase().includes(q))
      .slice(0, 12);
  }, [query, searchItems]);

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e) => {
      if (!dropdownRef.current?.contains(e.target) && !inputRef.current?.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const selectItem = (item) => {
    // Avoid duplicate filter types
    const existing = activeFilters.filter(f => f.type !== item.type);
    const next = [...existing, item];
    setActiveFilters(next);
    setQuery("");
    setOpen(false);
    onTextChange?.("");

    // Merge all filter values and notify parent
    const merged = {};
    next.forEach(f => Object.assign(merged, f.filters));
    onFilterChange(merged);
  };

  const removeFilter = (itemId) => {
    const next = activeFilters.filter(f => f.id !== itemId);
    setActiveFilters(next);
    const merged = {};
    next.forEach(f => Object.assign(merged, f.filters));
    onFilterChange(Object.keys(merged).length ? merged : null);
  };

  const clearAll = () => {
    setActiveFilters([]);
    setQuery("");
    onTextChange?.("");
    onFilterChange(null);
  };

  const iconMap = {
    user:     <User className="w-3.5 h-3.5 text-blue-500" />,
    building: <Building2 className="w-3.5 h-3.5 text-emerald-500" />,
    invoice:  <FileText className="w-3.5 h-3.5 text-amber-500" />,
    payer:    <CreditCard className="w-3.5 h-3.5 text-purple-500" />,
  };

  const typeColors = {
    resident: "bg-blue-50 text-blue-700 border-blue-200",
    facility: "bg-emerald-50 text-emerald-700 border-emerald-200",
    invoice:  "bg-amber-50 text-amber-700 border-amber-200",
    payer:    "bg-purple-50 text-purple-700 border-purple-200",
  };

  return (
    <div className="flex flex-col gap-2">
      {/* Search input */}
      <div className="relative">
        <Search className="absolute left-2.5 top-2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
        <Input
          ref={inputRef}
          placeholder="Search by resident, facility, invoice #, or payer…"
          value={query}
          onChange={e => { setQuery(e.target.value); setOpen(true); onTextChange?.(e.target.value); }}
          onFocus={() => query && setOpen(true)}
          className="pl-8 h-8 text-xs"
        />
        {query && (
          <button className="absolute right-2 top-2 text-muted-foreground hover:text-foreground" onClick={() => { setQuery(""); setOpen(false); onTextChange?.(""); }}>
            <X className="w-3.5 h-3.5" />
          </button>
        )}

        {query.trim() && filtered.length === 0 && (
          <p className="mt-1 text-xs text-muted-foreground" role="status">
            No matches for “{query.trim()}”.
          </p>
        )}
        {query.trim() && filtered.length > 0 && textHint && (
          <p className="mt-1 text-xs text-muted-foreground">{textHint}</p>
        )}

        {/* Dropdown results */}
        {open && filtered.length > 0 && (
          <div
            ref={dropdownRef}
            className="absolute z-50 top-full mt-1 w-full bg-popover border rounded-md shadow-lg max-h-64 overflow-y-auto"
          >
            {filtered.map(item => (
              <button
                key={`${item.type}-${item.id}`}
                className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-accent text-sm transition-colors"
                onMouseDown={(e) => { e.preventDefault(); selectItem(item); }}
              >
                {iconMap[item.icon]}
                <div className="flex-1 min-w-0">
                  <span className="font-medium truncate block">{item.label}</span>
                  <span className="text-xs text-muted-foreground truncate block">{item.sub}</span>
                </div>
                <Badge variant="outline" className={`text-xs capitalize shrink-0 ${typeColors[item.type]}`}>
                  {item.type}
                </Badge>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Active filter chips */}
      {activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Filtering by:</span>
          {activeFilters.map(item => (
            <Badge
              key={item.id}
              variant="outline"
              className={`text-xs flex items-center gap-1 pr-1 ${typeColors[item.type]}`}
            >
              {iconMap[item.icon]}
              <span>{item.label}</span>
              <button
                className="ml-0.5 hover:opacity-70"
                onClick={() => removeFilter(item.id)}
              >
                <X className="w-3 h-3" />
              </button>
            </Badge>
          ))}
          <Button variant="ghost" size="sm" className="h-5 text-xs text-muted-foreground px-1" onClick={clearAll}>
            Clear all
          </Button>
        </div>
      )}
    </div>
  );
}