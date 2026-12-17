import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Link } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";

// Read-only list of this home's repairs for the overseer: what is open, who is on it, the latest message, and a link to the task
// where she can write back. Data from home_repairs_read() (database refuses any home that is not hers).
export default function OverseerRepairsReadOnly({ facilityId }) {
  const { data, isLoading } = useQuery({
    queryKey: ["home-repairs-read", facilityId],
    enabled: !!facilityId,
    queryFn: async () => {
      const { data: res, error } = await supabase.rpc("home_repairs_read", { p_facility_id: facilityId, p_status: "all" });
      if (error) throw error;
      return res?.repairs || [];
    },
  });
  const rows = data || [];
  return (
    <Card>
      <CardHeader className="pb-2 pt-4 px-4"><CardTitle className="text-sm">Repairs at this home</CardTitle></CardHeader>
      <CardContent className="px-4 pb-4 space-y-2">
        {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
        {!isLoading && rows.length === 0 && <p className="text-sm text-muted-foreground">No repairs yet.</p>}
        {rows.map((r) => (
          <div key={r.task_id} className="border border-border rounded-lg p-3" data-testid="home-repair-row">
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-medium">{r.item_label}</p>
              <Badge className="text-xs">{r.urgent ? "Urgent · " : ""}{r.status}</Badge>
            </div>
            {r.note && <p className="text-xs text-muted-foreground mt-1">{r.note}</p>}
            <p className="text-xs text-muted-foreground mt-1">
              {r.due_date ? `Due ${String(r.due_date).slice(0, 10)}` : "No due date"}
              {r.on_it_by_name ? ` · ${r.on_it_by_name} is on it` : r.assigned_name ? ` · Assigned to ${r.assigned_name}` : ""}
            </p>
            {(r.large_item || r.plan) && (
              <p className="text-xs mt-1 font-medium">
                {r.large_item ? `Large item, due ${String(r.large_due).slice(0, 10)}` : ""}
                {r.large_item && r.plan ? " · " : ""}
                {r.plan ? (r.plan === "buy_new" ? "Plan: buy new" : "Plan: fix") : ""}
              </p>
            )}
            {r.last_message && (
              <p className="text-xs mt-1"><span className="font-semibold">{r.last_message_by || "Message"}:</span> {r.last_message}</p>
            )}
            <Link to={`/tasks?task=${r.task_id}`} className="text-xs text-blue-600 hover:underline">Open to message or ask for an update</Link>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
