import React from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { format, parseISO } from "date-fns";
import { History } from "lucide-react";

/**
 * StayHistorySection — read-only list of the resident's stays (resident_stay
 * rows), shown for ALL residents on the detail page (not just reactivated ones).
 *
 * resident_stay is NOT registered in the Supabase entity adapter (KNOWN_TABLES),
 * so it is read directly through the Supabase client — read-only. ALL writes to
 * resident_stay happen server-side inside the reactivate_resident RPC; this
 * component never mutates it.
 *
 * Facility names are resolved from the Facility entity adapter (already loaded
 * elsewhere on the page, but re-queried here so the component is self-contained).
 */
function safeFormat(dateStr) {
  if (!dateStr) return "—";
  try {
    return format(parseISO(dateStr), "MMM d, yyyy");
  } catch {
    return dateStr;
  }
}

export default function StayHistorySection({ residentId }) {
  const { data: stays = [], isLoading, isError } = useQuery({
    queryKey: ["resident-stays", residentId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("resident_stay")
        .select("*")
        .eq("resident_id", residentId)
        .order("stay_number", { ascending: true });
      if (error) throw error;
      return data || [];
    },
    enabled: !!residentId,
    staleTime: 30000,
  });

  const facilityIds = React.useMemo(
    () => Array.from(new Set(stays.map((s) => s.facility_id).filter(Boolean))),
    [stays]
  );

  const { data: facilityMap = {} } = useQuery({
    queryKey: ["resident-stay-facilities", facilityIds],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("facility")
        .select("id, name")
        .in("id", facilityIds);
      if (error) throw error;
      return Object.fromEntries((data || []).map((f) => [f.id, f]));
    },
    enabled: facilityIds.length > 0,
    staleTime: 60000,
  });

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <History className="w-4 h-4" />
          Stay History
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {isLoading ? (
          <p className="text-sm text-muted-foreground italic px-6 py-4">Loading stay history…</p>
        ) : isError ? (
          <p className="text-sm text-destructive italic px-6 py-4">Could not load stay history.</p>
        ) : stays.length === 0 ? (
          <p className="text-sm text-muted-foreground italic px-6 py-4">No stay history recorded.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16">Stay #</TableHead>
                <TableHead>Facility</TableHead>
                <TableHead>Move-In</TableHead>
                <TableHead>Discharge</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead className="w-24">Current</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stays.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="text-sm font-medium">{s.stay_number ?? "—"}</TableCell>
                  <TableCell className="text-sm">{facilityMap[s.facility_id]?.name || "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{safeFormat(s.move_in_date)}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {s.discharge_date ? safeFormat(s.discharge_date) : <span className="italic">—</span>}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {s.discharge_reason ? String(s.discharge_reason).replace(/_/g, " ") : "—"}
                  </TableCell>
                  <TableCell>
                    {s.is_current ? (
                      <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">Current</Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
