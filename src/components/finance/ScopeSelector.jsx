import React from "react";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLLC } from "./LLCContext";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import { getOperatingFacilities } from "@/lib/facilityPicker";

export default function ScopeSelector({ allowAll = true }) {
  const { selectedLLCId, setSelectedLLCId, allLLCs } = useLLC();

  const { data: rawFacilities = [] } = useQuery({
    queryKey: ["facilities-for-scope"],
    queryFn: () => base44.entities.Facility.list(),
  });
  // Operating homes only, sorted numerically by home_number — see
  // src/lib/facilityPicker.js.
  const facilities = React.useMemo(() => getOperatingFacilities(rawFacilities), [rawFacilities]);

  // Display label for the current selection
  const selectedLLC = allLLCs.find(l => l.id === selectedLLCId);
  const selectedFacility = selectedLLCId?.startsWith("fac:")
    ? facilities.find(f => f.id === selectedLLCId.replace("fac:", ""))
    : null;

  const displayLabel = selectedFacility
    ? selectedFacility.name
    : selectedLLC ? llcShortName(selectedLLC) : "All Entities";

  return (
    <Select value={selectedLLCId} onValueChange={setSelectedLLCId}>
      <SelectTrigger className="w-56 h-8 text-xs bg-primary text-primary-foreground border-primary font-semibold hover:bg-primary/90">
        <SelectValue placeholder="All Entities">{displayLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {allowAll && <SelectItem value="all">All Entities</SelectItem>}

        <SelectGroup>
          <SelectLabel className="text-xs font-bold uppercase tracking-wide text-muted-foreground px-2 py-1.5">By LLC</SelectLabel>
          {sortLlcsByLabel(allLLCs).map(llc => (
            <SelectItem key={llc.id} value={llc.id}>{llcShortName(llc)}</SelectItem>
          ))}
        </SelectGroup>

        {facilities.length > 0 && (
          <SelectGroup>
            <SelectLabel className="text-xs font-bold uppercase tracking-wide text-muted-foreground px-2 py-1.5">By Facility</SelectLabel>
            {facilities.map(f => (
              <SelectItem key={f.id} value={`fac:${f.id}`}>{f.name}</SelectItem>
            ))}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  );
}