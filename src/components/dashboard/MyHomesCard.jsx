import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Home, Building2, ChevronRight, Search } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/lib/AuthContext";
import { useFacility } from "@/lib/FacilityContext";
import { filterFacilitiesByName, canSeeMyHomes, MY_HOMES_SEARCH_THRESHOLD } from "@/lib/myHomesNav";

// Secondary entry point for the home switcher — a compact card grid rendered
// above the dashboard's Quick Actions. The SIDEBAR "My Homes" group is the
// primary mechanism and works independently of this; this is convenience only.
//
// Clicking a home mirrors the sidebar: set it active + open its full workspace
// at /care-home?facility_id=<id>. When no homes are assigned we show a helpful
// card (NOT a dead-end like CaregiverPortal.jsx:117-123).
export default function MyHomesCard() {
  const navigate = useNavigate();
  const { functionalRole } = useAuth();
  const { myFacilities, activeFacilityId, setActiveFacility } = useFacility();
  const [query, setQuery] = useState("");

  // Role gate (single source of truth in myHomesNav). Defensive: these
  // dashboards only render for home roles, but keep the switcher consistent
  // with the sidebar so it never appears for a non-home role.
  if (!canSeeMyHomes(functionalRole)) return null;

  if (myFacilities.length === 0) {
    return (
      <div className="mb-8">
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3 flex items-center gap-2">
          <Home className="w-4 h-4" /> My Homes
        </h2>
        <Card>
          <CardContent className="py-8 text-center space-y-2">
            <Building2 className="w-8 h-8 text-muted-foreground/50 mx-auto" />
            <p className="text-sm font-medium">No homes are assigned to you yet.</p>
            <p className="text-xs text-muted-foreground">
              Contact an administrator to be granted access to one or more homes.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const showSearch = myFacilities.length > MY_HOMES_SEARCH_THRESHOLD;
  const visible = filterFacilitiesByName(myFacilities, query);

  const onSelect = (id) => {
    setActiveFacility(id);
    navigate(`/care-home?facility_id=${id}`);
  };

  return (
    <div className="mb-8">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
          <Home className="w-4 h-4" /> My Homes
          <span className="text-muted-foreground/60">({myFacilities.length})</span>
        </h2>
        {showSearch && (
          <div className="flex items-center gap-1.5 w-48">
            <Search className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter homes…"
              className="flex-1 min-w-0 bg-muted/50 border border-border rounded-md px-2 py-1 text-xs text-foreground outline-none"
            />
          </div>
        )}
      </div>
      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground italic px-1 py-2">No homes match “{query}”.</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {visible.map((f) => {
            const active = f.id === activeFacilityId;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => onSelect(f.id)}
                aria-current={active ? "true" : undefined}
                className={`flex items-center justify-between p-4 border rounded-lg text-left transition-colors ${
                  active ? "border-primary bg-primary/5" : "bg-card hover:bg-accent"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Building2 className={`w-4 h-4 shrink-0 ${active ? "text-primary" : "text-muted-foreground"}`} />
                  <span className="text-sm font-medium truncate">{f.name}</span>
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
