import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/lib/supabaseClient";

// Supplies: min / max per item for one home. Someone counts what is on the shelf; below the minimum the home gets ONE
// order request (max minus on hand). The overseer (or leadership) approves it; "Received" refills the item to its maximum.
// It is a list for whoever shops. Nothing is bought or paid from here. All access is through the home_supply_* functions.
export default function SuppliesTab({ facilityId }) {
  const qc = useQueryClient();
  const key = ["home-supplies", facilityId];
  const { data: items = [], isLoading, error } = useQuery({
    queryKey: key, enabled: !!facilityId,
    queryFn: async () => {
      const { data, error: e } = await supabase.rpc("home_supply_list", { p_facility: facilityId });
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
  const [counts, setCounts] = useState({});
  const [msg, setMsg] = useState("");
  const [nw, setNw] = useState({ name: "", unit: "each", min: "", max: "", store: "Walmart" });

  const run = async (fn, args, ok) => {
    setMsg("");
    const { error: e } = await supabase.rpc(fn, args);
    if (e) { setMsg(e.message || "Could not save."); return; }
    if (ok) setMsg(ok);
    qc.invalidateQueries({ queryKey: key });
  };

  if (enabled === false) return <p className="text-sm text-slate-500">Supplies is not open yet. It will open together with the home menu.</p>;
  if (isLoading) return <p className="text-sm text-slate-500">Loading supplies…</p>;
  if (error) return <p className="text-sm text-red-600">Supplies could not be loaded.</p>;
  const requests = items.filter((i) => i.request);
  return (
    <div className="space-y-4">
      {msg && <p className="text-sm text-slate-700">{msg}</p>}
      <Card>
        <CardHeader><CardTitle className="text-base">Orders to approve ({requests.length})</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {requests.length === 0 && <p className="text-sm text-slate-500">Nothing to order right now.</p>}
          {requests.map((i) => (
            <div key={i.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">{i.name}</span>
              <span>order {i.request.qty} {i.unit} from {i.store}</span>
              <span className="text-slate-500">({i.request.status === "approved" ? "approved, waiting to arrive" : "needs approval"})</span>
              {i.request.status === "requested" && (<>
                <Button size="sm" onClick={() => run("home_supply_request_decide", { p_request: i.request.id, p_decision: "approved" })}>Approve</Button>
                <Button size="sm" variant="outline" onClick={() => run("home_supply_request_decide", { p_request: i.request.id, p_decision: "declined" })}>Decline</Button>
              </>)}
              {i.request.status === "approved" && (
                <Button size="sm" onClick={() => run("home_supply_request_decide", { p_request: i.request.id, p_decision: "received" })}>Mark received</Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Supplies on hand</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {items.length === 0 && (
            <Button onClick={() => run("home_supply_seed", { p_facility: facilityId }, "Starter list added. Edit the minimums and maximums for this home.")}>Add starter list</Button>
          )}
          {items.map((i) => (
            <div key={i.id} className="flex flex-wrap items-center gap-2 text-sm border-b pb-2">
              <span className="w-44 font-medium">{i.name}{i.low && <span className="ml-2 text-red-600">LOW</span>}</span>
              <span className="text-slate-500">min {i.min_qty} / max {i.max_qty} {i.unit} · {i.store}</span>
              <span className="text-slate-500">on hand: {i.on_hand ?? "not counted"}</span>
              <Input className="w-20 h-8" type="number" min="0" placeholder="Count"
                value={counts[i.id] ?? ""} onChange={(e) => setCounts({ ...counts, [i.id]: e.target.value })} />
              <Button size="sm" disabled={counts[i.id] === undefined || counts[i.id] === ""}
                onClick={async () => { await run("home_supply_count", { p_item: i.id, p_on_hand: Number(counts[i.id]) }); setCounts({ ...counts, [i.id]: "" }); }}>Save count</Button>
              <Button size="sm" variant="ghost" onClick={() => run("home_supply_item_save", { p_facility: facilityId, p_id: i.id, p_name: i.name, p_unit: i.unit, p_min: i.min_qty, p_max: i.max_qty, p_store: i.store, p_active: false })}>Remove</Button>
            </div>
          ))}
          <div className="flex flex-wrap items-end gap-2 pt-2">
            <Input className="w-44 h-8" placeholder="New item" value={nw.name} onChange={(e) => setNw({ ...nw, name: e.target.value })} />
            <Input className="w-20 h-8" placeholder="Unit" value={nw.unit} onChange={(e) => setNw({ ...nw, unit: e.target.value })} />
            <Input className="w-16 h-8" type="number" min="0" placeholder="Min" value={nw.min} onChange={(e) => setNw({ ...nw, min: e.target.value })} />
            <Input className="w-16 h-8" type="number" min="0" placeholder="Max" value={nw.max} onChange={(e) => setNw({ ...nw, max: e.target.value })} />
            <Input className="w-28 h-8" placeholder="Store" value={nw.store} onChange={(e) => setNw({ ...nw, store: e.target.value })} />
            <Button size="sm" disabled={!nw.name.trim() || nw.min === "" || nw.max === "" || Number(nw.max) < Number(nw.min)}
              onClick={async () => { await run("home_supply_item_save", { p_facility: facilityId, p_id: null, p_name: nw.name, p_unit: nw.unit, p_min: Number(nw.min), p_max: Number(nw.max), p_store: nw.store, p_active: true }); setNw({ name: "", unit: "each", min: "", max: "", store: "Walmart" }); }}>Add item</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
