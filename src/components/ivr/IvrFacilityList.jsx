import React from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Search, Plus } from 'lucide-react';

export default function IvrFacilityList({
  facilities,
  selectedId,
  onSelect,
  onAdd,
  loading,
  searchTerm,
  onSearchChange,
  filterActive,
  onFilterChange,
}) {
  const filtered = facilities.filter(f => {
    const matchesSearch = f.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          f.telnyx_number.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesFilter = !filterActive || f.is_active;
    return matchesSearch && matchesFilter;
  });

  return (
    <div className="flex flex-col h-full bg-muted/30 rounded-lg overflow-hidden border border-border">
      {/* Header */}
      <div className="shrink-0 border-b border-border p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-sm text-foreground">Facilities</h3>
          <Button size="sm" variant="default" onClick={onAdd} className="h-7 text-xs gap-1">
            <Plus className="w-3 h-3" />
            Add
          </Button>
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            placeholder="Search facilities..."
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            className="pl-8 h-8 text-xs"
          />
        </div>

        {/* Filter */}
        <div className="flex gap-2">
          <Button
            size="sm"
            variant={filterActive ? 'default' : 'outline'}
            onClick={() => onFilterChange(!filterActive)}
            className="h-6 text-xs flex-1"
          >
            Active Only
          </Button>
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex items-center justify-center h-32">
            <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex items-center justify-center h-32 text-center px-4">
            <p className="text-xs text-muted-foreground">No facilities found</p>
          </div>
        ) : (
          <div className="space-y-2 p-3">
            {filtered.map((facility) => (
              <button
                key={facility.id}
                onClick={() => onSelect(facility)}
                className={`w-full text-left p-3 rounded-lg transition-all ${
                  selectedId === facility.id
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'bg-card hover:bg-card/80 text-foreground border border-border hover:border-primary/50'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold truncate">{facility.name}</p>
                    <p className="text-xs opacity-80 truncate font-mono">{facility.telnyx_number}</p>
                  </div>
                  <Badge
                    variant="outline"
                    className={`text-xs shrink-0 ${
                      facility.is_active
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-slate-100 text-slate-600 border-slate-200'
                    }`}
                  >
                    {facility.is_active ? 'Active' : 'Inactive'}
                  </Badge>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}