import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { getVisitPoc, setVisitPoc, completeVisitPoc } from "@/lib/visitPocApi";

/** "Is POC training required?" plus, when yes, one row per person who was on site. Only for a saved visit. */
export default function VisitPocSection({ visitId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ["visit-poc", visitId];
  const q = useQuery({ queryKey: key, enabled: Boolean(visitId), queryFn: () => getVisitPoc(visitId), retry: false });
  const [form, setForm] = useState({});
  if (!visitId || q.isError || !q.data) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const fail = (e) => toast({ title: "Not saved", description: e.message, variant: "destructive" });
  const value = q.data.poc_required === true ? "yes" : q.data.poc_required === false ? "no" : "";
  const onChange = async (e) => {
    const v = e.target.value;
    try { await setVisitPoc(visitId, v === "" ? null : v === "yes"); refresh(); } catch (err) { fail(err); }
  };
  const people = q.data.people || [];
  return (
    <div className="space-y-2" data-testid="visit-poc">
      <h4 className="font-semibold text-sm">Is POC training now required for the staff?</h4>
      <select className="border rounded h-9 px-2 text-sm bg-white" value={value} onChange={onChange}>
        <option value="">Not answered</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </select>
      {value === "yes" && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Only the people who were on site during this visit owe it.</p>
          {people.length === 0 && <p className="text-xs text-muted-foreground">Pick who was on site above and save the visit first.</p>}
          {people.map((p) => {
            const f = form[p.staff_id] || { date: todayLA(), hours: "", trainer: "" };
            const set = (patch) => setForm({ ...form, [p.staff_id]: { ...f, ...patch } });
            return (
              <div key={p.staff_id} className="rounded border bg-white p-2 text-sm space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{p.name}</span>
                  {p.completed_on
                    ? <span className="text-xs text-green-700">Done {p.completed_on}, {Number(p.hours)} hrs, {p.trainer_name}</span>
                    : <span className="text-xs text-amber-700">Still owed</span>}
                </div>
                {!p.completed_on && (
                  <div className="grid gap-1 sm:grid-cols-4">
                    <Input type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} />
                    <Input type="number" step="0.25" placeholder="Hours" value={f.hours} onChange={(e) => set({ hours: e.target.value })} />
                    <Input placeholder="Trainer" value={f.trainer} onChange={(e) => set({ trainer: e.target.value })} />
                    <Button size="sm" disabled={!f.hours || !f.trainer}
                      onClick={async () => { try { await completeVisitPoc({ visitId, staffId: p.staff_id, ...f }); refresh(); } catch (err) { fail(err); } }}>
                      Record
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
