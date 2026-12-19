import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { buildAkaDisambiguator } from "@/lib/staffAka";
import { pickableFacilities } from "@/lib/facilityPicker";

const EMPTY = { staff_id: "", facility_id: "", shift_date: "", start_time: "", end_time: "", status: "scheduled" };

export default function ShiftFormDialog({ open, onOpenChange, shift, preselectedStaffId }) {
  const [form, setForm] = useState(EMPTY);
  const qc = useQueryClient();

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: allStaff = [] } = useQuery({ queryKey: ["staff"], queryFn: () => base44.entities.Staff.list() });

  // Filter staff by selected facility
  const facilityStaff = form.facility_id
    ? allStaff.filter(s => s.assigned_facility_id === form.facility_id && s.status === "active")
    : allStaff.filter(s => s.status === "active");
  // Disambiguate same-surname caregivers in the options — a mix-up here is a
  // payroll error (different people, different rates/homes). Built over the
  // options actually shown so the "shared last name" test matches the list.
  const akaFor = buildAkaDisambiguator(facilityStaff);

  useEffect(() => {
    if (shift) {
      setForm({ ...EMPTY, ...shift });
    } else {
      setForm({ ...EMPTY, staff_id: preselectedStaffId || "" });
    }
  }, [shift, open, preselectedStaffId]);

  const mutation = useMutation({
    mutationFn: (data) => shift ? base44.entities.Shift.update(shift.id, data) : base44.entities.Shift.create(data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["shifts"] }); onOpenChange(false); },
  });

  const f = (k) => (v) => setForm(p => ({ ...p, [k]: v }));

  const staffName = (s) => `${s.first_name} ${s.last_name}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{shift ? "Edit Shift" : "Create Shift"}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-4 py-2">
          <div className="col-span-2">
            <Label>Facility *</Label>
            <Select value={form.facility_id} onValueChange={v => setForm(p => ({ ...p, facility_id: v, staff_id: "" }))}>
              <SelectTrigger><SelectValue placeholder="Select facility" /></SelectTrigger>
              <SelectContent>
                {pickableFacilities(facilities, [form.facility_id]).map(fac => <SelectItem key={fac.id} value={fac.id}>{fac.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-2">
            <Label>Staff Member *</Label>
            <Select value={form.staff_id} onValueChange={f("staff_id")}>
              <SelectTrigger><SelectValue placeholder="Select staff" /></SelectTrigger>
              <SelectContent>
                {facilityStaff.map(s => {
                  const aka = akaFor(s);
                  return (
                    <SelectItem key={s.id} value={s.id}>
                      {staffName(s)}{aka ? ` (${aka})` : ""} — {s.role}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-2">
            <Label>Shift Date *</Label>
            <Input type="date" value={form.shift_date} onChange={e => f("shift_date")(e.target.value)} />
          </div>
          <div>
            <Label>Start Time *</Label>
            <Input type="time" value={form.start_time} onChange={e => f("start_time")(e.target.value)} />
          </div>
          <div>
            <Label>End Time *</Label>
            <Input type="time" value={form.end_time} onChange={e => f("end_time")(e.target.value)} />
          </div>
          <div className="col-span-2">
            <Label>Status</Label>
            <Select value={form.status} onValueChange={f("status")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="scheduled">Scheduled</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="missed">Missed</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!form.staff_id || !form.facility_id || !form.shift_date || !form.start_time || !form.end_time || mutation.isPending}
            onClick={() => mutation.mutate(form)}
          >
            {mutation.isPending ? "Saving…" : shift ? "Save Changes" : "Create Shift"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}