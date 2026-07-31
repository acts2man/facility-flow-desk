import React from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { format, parseISO } from "date-fns";
import { History } from "lucide-react";
import { facilityLabel } from "@/lib/reactivation";

/**
 * StayHistorySection — read-only list of the resident's stays (resident_stay
 * rows), shown for ALL residents on the detail page (not just reactivated ones).
 *
 * resident_stay is NOT registered in the Supabase entity adapter (KNOWN_TABLES),
 * so it is read directly through the Supabase client — read-only. ALL writes to
 * resident_stay happen server-side inside the discharge_resident and
 * reactivate_resident RPCs; this component never mutates it.
 */
function safeFormat(dateStr) {
  if (!dateStr) return "—";
  try {
    return format(parseISO(String(dateStr).slice(0, 10)), "MMM d, yyyy");
  } catch {
    return dateStr;
  }
}

/** '14:30:00' → '2:30 PM'. Returns null when there is no time on the stay. */
function formatTime(timeStr) {
  if (!timeStr) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(timeStr));
  if (!m) return String(timeStr);
  const hours = Number(m[1]);
  const suffix = hours >= 12 ? "PM" : "AM";
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${h12}:${m[2]} ${suffix}`;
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
        .select("id, name, display_name, home_number")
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
                <TableHead>Home</TableHead>
                <TableHead>Move-In</TableHead>
                <TableHead>Discharge</TableHead>
                <TableHead>Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stays.map((s) => {
                const time = formatTime(s.move_in_time);
                return (
                  <TableRow
                    key={s.id}
                    className={s.is_current ? "bg-emerald-50/60 hover:bg-emerald-50" : undefined}
                  >
                    <TableCell className="text-sm font-medium">{s.stay_number ?? "—"}</TableCell>
                    <TableCell className="text-sm">
                      {facilityMap[s.facility_id] ? facilityLabel(facilityMap[s.facility_id]) : "—"}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {safeFormat(s.move_in_date)}
                      {time ? <span className="text-xs"> · {time}</span> : null}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {s.discharge_date ? (
                        safeFormat(s.discharge_date)
                      ) : s.is_current ? (
                        <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">Current</Badge>
                      ) : (
                        <span className="italic">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[24rem]">
                      <span className="line-clamp-2">
                        {s.notes || (s.discharge_reason ? String(s.discharge_reason).replace(/_/g, " ") : "—")}
                      </span>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
