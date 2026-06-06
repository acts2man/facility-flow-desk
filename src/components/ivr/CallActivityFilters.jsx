import React from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Calendar } from 'lucide-react';
import { format, subDays } from 'date-fns';

export default function CallActivityFilters({
  selectedFacility,
  onFacilityChange,
  facilities,
  dateRange,
  onDateRangeChange,
}) {
  const presetRanges = [
    { label: 'Last 24h', days: 1 },
    { label: 'Last 7d', days: 7 },
    { label: 'Last 30d', days: 30 },
  ];

  const handlePresetRange = (days) => {
    const to = new Date();
    const from = subDays(to, days);
    onDateRangeChange({ from, to });
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      {/* Facility Filter */}
      <div className="flex items-center gap-2">
        <Label htmlFor="facility" className="text-xs font-semibold shrink-0">
          Facility:
        </Label>
        <Select value={selectedFacility} onValueChange={onFacilityChange}>
          <SelectTrigger id="facility" className="w-48 h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {facilities.map((f) => (
              <SelectItem key={f.id} value={f.id}>
                {f.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Date Range Presets */}
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-1 text-xs">
          <Calendar className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="font-semibold text-muted-foreground">Date:</span>
        </div>
        {presetRanges.map((preset) => (
          <Button
            key={preset.days}
            size="sm"
            variant="outline"
            onClick={() => handlePresetRange(preset.days)}
            className="h-7 text-xs px-2"
          >
            {preset.label}
          </Button>
        ))}
      </div>

      {/* Current Range Display */}
      <div className="text-xs text-muted-foreground">
        {format(dateRange.from, 'MMM dd')} — {format(dateRange.to, 'MMM dd')}
      </div>
    </div>
  );
}