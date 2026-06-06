import React from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import StatusBadge from "@/components/StatusBadge";
import { format, parseISO } from "date-fns";
import { History } from "lucide-react";

export default function AssignmentHistory({ assignments, bedMap, roomMap, facilityMap }) {
  const sorted = [...assignments].sort((a, b) => new Date(b.start_date) - new Date(a.start_date));

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <History className="w-4 h-4" />
          Assignment History
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {sorted.length === 0 ? (
          <p className="text-sm text-muted-foreground italic px-6 py-4">No assignment history.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Facility</TableHead>
                <TableHead>Room</TableHead>
                <TableHead>Bed</TableHead>
                <TableHead>Start Date</TableHead>
                <TableHead>End Date</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map(a => {
                const bed = bedMap[a.bed_id];
                const room = bed ? roomMap[bed.room_id] : null;
                const facility = room ? facilityMap[room.facility_id] : null;
                return (
                  <TableRow key={a.id}>
                    <TableCell className="text-sm">{facility?.name || "—"}</TableCell>
                    <TableCell className="text-sm">{room ? `Room ${room.room_number}` : "—"}</TableCell>
                    <TableCell className="text-sm">{bed ? `Bed ${bed.bed_label}` : "—"}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {a.start_date ? format(parseISO(a.start_date), "MMM d, yyyy") : "—"}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {a.end_date ? format(parseISO(a.end_date), "MMM d, yyyy") : <span className="italic">Active</span>}
                    </TableCell>
                    <TableCell><StatusBadge status={a.status} /></TableCell>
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