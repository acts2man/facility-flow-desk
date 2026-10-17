import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { listAll } from "@/lib/paginatedFetch";
import { todayLA } from "@/lib/dateLA";
import {
  otherHolders, leadName, TENTATIVE_STYLE, TENTATIVE_STATUSES, TENTATIVE_STATUS_OTHER, tentativeHoldError,
} from "@/lib/tentativeHold";
import { fetchHoldLeads, HOLD_LEADS_QUERY_KEY } from "@/lib/tentativeHoldData";

// Radix Select cannot hold "" as an item value; this sentinel clears a field.
const NONE = "__none__";

/**
 * Tentative hold inputs: room (in the target home) -> optional bed -> status
 * (8 options; Other shows a text box) -> optional expected move-in date.
 * Controlled: `value` holds target_facility_id / target_room_id /
 * target_bed_id / expected_move_in_date / tentative_status /
 * tentative_status_other as strings ("" = not set); `onChange(patch)` merges.
 *
 * A tentative hold is a note on the lead only: it never creates an assignment
 * or changes a bed. Two leads may hold the same bed; we warn, never block.
 */
export default function TentativeHoldFields({ value, onChange, leadId = null, enabled = true }) {
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => listAll("Room"), enabled });
  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => listAll("Bed"), enabled });
  const { data: holdLeads = [] } = useQuery({ queryKey: HOLD_LEADS_QUERY_KEY, queryFn: fetchHoldLeads, enabled });

  const facilityId = value.target_facility_id || "";
  const roomId = value.target_room_id || "";
  const roomOptions = rooms
    .filter(r => r.facility_id === facilityId && (r.status === "active" || r.id === roomId))
    .sort((a, b) => String(a.room_number).localeCompare(String(b.room_number), undefined, { numeric: true }));
  const bedOptions = beds
    .filter(b => b.room_id === roomId)
    .sort((a, b) => String(a.bed_label).localeCompare(String(b.bed_label), undefined, { numeric: true }));

  const others = otherHolders(holdLeads, {
    id: leadId,
    target_room_id: roomId || null,
    target_bed_id: value.target_bed_id || null,
  });
  const today = todayLA();
  const overdue = !!(roomId && value.expected_move_in_date && value.expected_move_in_date < today);

  return (
    <div className="space-y-2 rounded-md border border-dashed p-3" style={{ borderColor: TENTATIVE_STYLE.border }}>
      <div>
        <p className="text-sm font-semibold" style={{ color: TENTATIVE_STYLE.text }}>Hold a room for this lead</p>
        <p className="text-xs text-muted-foreground">
          Shows on the Vacancy Tracker as a Tentative card. It does not reserve the bed.
        </p>
      </div>
      {!facilityId ? (
        <p className="text-xs text-muted-foreground">Pick a target home first.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Room</Label>
              <Select
                value={roomId}
                onValueChange={v => onChange(v === NONE
                  ? { target_room_id: "", target_bed_id: "", tentative_status: "", tentative_status_other: "" }
                  : { target_room_id: v, target_bed_id: "" })}
              >
                <SelectTrigger className="mt-1"><SelectValue placeholder="No hold" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No hold</SelectItem>
                  {roomOptions.map(r => (
                    <SelectItem key={r.id} value={r.id}>Rm {r.room_number}{r.status !== "active" ? " (inactive)" : ""}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Bed (optional)</Label>
              <Select
                value={value.target_bed_id || ""}
                onValueChange={v => onChange({ target_bed_id: v === NONE ? "" : v })}
                disabled={!roomId}
              >
                <SelectTrigger className="mt-1"><SelectValue placeholder="Whole room" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Whole room</SelectItem>
                  {bedOptions.map(b => (
                    <SelectItem key={b.id} value={b.id}>Bed {b.bed_label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label>Status</Label>
            <Select
              value={value.tentative_status || ""}
              onValueChange={v => onChange({
                tentative_status: v === NONE ? "" : v,
                ...(v === TENTATIVE_STATUS_OTHER ? {} : { tentative_status_other: "" }),
              })}
              disabled={!roomId}
            >
              <SelectTrigger className="mt-1"><SelectValue placeholder="Pick a status (optional)" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>No status</SelectItem>
                {TENTATIVE_STATUSES.map(st => (
                  <SelectItem key={st.value} value={st.value}>{st.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {value.tentative_status === TENTATIVE_STATUS_OTHER && (
              <Input
                className="mt-2"
                placeholder="Type the status"
                value={value.tentative_status_other || ""}
                onChange={e => onChange({ tentative_status_other: e.target.value })}
              />
            )}
          </div>
          <div>
            <Label>Expected move-in date (optional)</Label>
            <Input
              type="date"
              className="mt-1"
              value={value.expected_move_in_date || ""}
              onChange={e => onChange({ expected_move_in_date: e.target.value })}
              disabled={!roomId}
            />
          </div>
          {tentativeHoldError(value) && (
            <p className="text-xs text-destructive">{tentativeHoldError(value)}</p>
          )}
          {overdue && (
            <p className="text-xs text-amber-700">The expected date has passed (today is {today}). The hold stays until you change or clear it.</p>
          )}
          {others.length > 0 && (
            <p className="text-xs text-amber-700">
              Heads up: {others.length === 1 ? "another lead is" : `${others.length} other leads are`} also holding this
              {value.target_bed_id ? " bed" : " room"}: {others.map(leadName).join(", ")}. Saving is still allowed.
            </p>
          )}
        </>
      )}
    </div>
  );
}
