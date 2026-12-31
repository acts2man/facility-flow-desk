import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/lib/supabaseClient";

// Count only: a caregiver of the home types what is on the shelf. Orders, minimums and approvals stay with the overseer.
export default function SuppliesCountTab({ facilityId }) {
  const qc = useQueryClient();
  const key = ["home-supply-count", facilityId];
  const { data: items = [], isLoading, error } = useQuery({
    queryKey: key, enabled: !!facilityId,
    queryFn: async () => {
      const { data, error: e } = await supabase.rpc("home_supply_count_list", { p_facility: facilityId });
      if (e) throw e;
      return data || [];
    },
  });
  const { data: enabled } = useQuery({
    queryKey: ["home-supply-enabled"],
    queryFn: async () => {
      const { data, error: e } = await supabase.rpc("home_supply_enabled");
      if (e) throw e;
      return data === true;
    },
  });
  const [vals, setVals] = useState({});
  const [msg, setMsg] = useState("");
  const save = async (i) => {
    setMsg("");
    const { error: e } = await supabase.rpc("home_supply_count", { p_item: i.id, p_on_hand: Number(vals[i.id]) });
    if (e) { setMsg(e.message || "Could not save the count."); return; }
    setMsg(`${i.name} saved.`);
    setVals({ ...vals, [i.id]: "" });
    qc.invalidateQueries({ queryKey: key });
  };
  const markLow = async (i) => {
    setMsg("");
    const { error: e } = await supabase.rpc("home_supply_mark_low", { p_item: i.id });
    if (e) { setMsg(e.message || "Could not send that."); return; }
    setMsg(`${i.name} marked low. The overseer will be asked to approve an order.`);
    qc.invalidateQueries({ queryKey: key });
  };
  if (enabled === false) return <p className="text-sm text-slate-500">Supplies is not open yet. It will open together with the home menu.</p>;
  if (isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (error) return <p className="text-sm text-red-600">Supplies could not be loaded.</p>;
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Count supplies</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {msg && <p className="text-sm text-slate-700">{msg}</p>}
        {items.length === 0 && <p className="text-sm text-slate-500">No supply list has been set up for this home yet.</p>}
        {items.map((i) => (
          <div key={i.id} className="flex flex-wrap items-center gap-2 text-sm border-b pb-2">
            <span className="w-44 font-medium">{i.name}</span>
            <span className="text-slate-500">last count: {i.on_hand ?? "none"} {i.on_hand != null ? i.unit : ""}</span>
            <Input className="w-20 h-8" type="number" min="0" placeholder="Now" value={vals[i.id] ?? ""}
              onChange={(e) => setVals({ ...vals, [i.id]: e.target.value })} />
            <Button size="sm" disabled={vals[i.id] === undefined || vals[i.id] === ""} onClick={() => save(i)}>Save count</Button>
            <Button size="sm" variant="outline" onClick={() => markLow(i)}>Low</Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
