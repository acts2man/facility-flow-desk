import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { supabase } from "@/lib/supabaseClient";
import { overseerVendorLine } from "@/lib/vendorRouting";

// Read-only list of this home's repairs for the overseer: what is open, who is on it, the latest message, and a link to the task
// where she can write back. Data from home_repairs_read() (database refuses any home that is not hers).
function MessageBox({ taskId, onSent }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const send = async () => {
    setBusy(true); setMsg("");
    const { data, error } = await supabase.rpc("home_task_post_message", { p_task_id: taskId, p_body: text });
    setBusy(false);
    if (error || data?.ok === false) { setMsg(data?.error || "Could not send. Nothing was changed."); return; }
    setText(""); setMsg("Sent."); onSent?.();
  };
  return (
    <div className="mt-2 flex gap-2 items-start">
      <textarea className="flex-1 border rounded px-2 py-1 text-sm bg-background min-h-[40px]" maxLength={2000} placeholder="Write a message or ask for an update" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex flex-col gap-1">
        <Button size="sm" onClick={send} disabled={busy || !text.trim()}>{busy ? "Sending..." : "Send"}</Button>
        {msg && <span className="text-xs text-muted-foreground">{msg}</span>}
      </div>
    </div>
  );
}

function OtherTasks({ facilityId }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["home-maintenance-tasks", facilityId],
    enabled: !!facilityId,
    queryFn: async () => {
      const { data: res, error } = await supabase.rpc("home_maintenance_tasks", { p_facility_id: facilityId, p_status: "all" });
      if (error) throw error;
      return res?.tasks || [];
    },
  });
  const rows = data || [];
  return (
    <Card>
      <CardHeader className="pb-2 pt-4 px-4"><CardTitle className="text-sm">Other maintenance tasks at this home</CardTitle></CardHeader>
      <CardContent className="px-4 pb-4 space-y-2">
        {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
        {!isLoading && rows.length === 0 && <p className="text-sm text-muted-foreground">No other maintenance tasks for this home.</p>}
        {rows.map((r) => (
          <div key={r.task_id} className="border border-border rounded-lg p-3" data-testid="home-maint-task-row">
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-medium">{r.title}</p>
              <Badge className="text-xs">{r.is_buy_task ? "Buy · " : ""}{r.status}</Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {r.due_date ? `Due ${String(r.due_date).slice(0, 10)}` : "No due date"}{r.assigned_name ? ` · ${r.assigned_name}` : ""}
            </p>
            {r.last_message && <p className="text-xs mt-1"><span className="font-semibold">{r.last_message_by || "Message"}:</span> {r.last_message}</p>}
            <MessageBox taskId={r.task_id} onSent={() => qc.invalidateQueries({ queryKey: ["home-maintenance-tasks", facilityId] })} />
            <Link to={`/tasks?task=${r.task_id}`} className="text-xs text-blue-600 hover:underline">Open in Tasks</Link>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export default function OverseerRepairsReadOnly({ facilityId }) {
  const qc = useQueryClient();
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
    <div className="space-y-6">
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
            {overseerVendorLine(r) && (
              <p className="text-xs mt-1 font-medium text-sky-800" data-testid="vendor-line">{overseerVendorLine(r)}</p>
            )}
            {r.fixed_by === "self" && <p className="text-xs mt-1 text-muted-foreground">Maintenance is fixing this in house.</p>}
            {r.last_message && (
              <p className="text-xs mt-1"><span className="font-semibold">{r.last_message_by || "Message"}:</span> {r.last_message}</p>
            )}
            <MessageBox taskId={r.task_id} onSent={() => qc.invalidateQueries({ queryKey: ["home-repairs-read", facilityId] })} />
            <Link to={`/tasks?task=${r.task_id}`} className="text-xs text-blue-600 hover:underline">Open in Tasks</Link>
          </div>
        ))}
      </CardContent>
    </Card>
    <OtherTasks facilityId={facilityId} />
    </div>
  );
}
