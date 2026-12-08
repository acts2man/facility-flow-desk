import React, { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/lib/supabaseClient";
import { licensingItemHref } from "@/lib/licensingTasks";
import { useLicensingAuthorLabel } from "@/components/licensing/useLicensingAuthors";

const LIMIT = 200;
const whenLA = (ts) => {
  if (!ts) return "—";
  const d = new Date(String(ts).endsWith("Z") || /[+-]\d\d:?\d\d$/.test(String(ts)) ? ts : `${ts}Z`);
  return d.toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" });
};

/**
 * The Tasks-page view of a licensing review task. It is a licensing task
 * (shared, or assigned to the item's responsible person), worked from the Licensing page — so this dialog is
 * read-only (no submit / edit / reassign / snooze / delete; the database
 * refuses those anyway) and every author renders through the Licensing label
 * rule ("CRM Admin" for a system-role account).
 */
export default function LicensingTaskDialog({ task, open, onOpenChange }) {
  const taskId = task?.id || null;
  const { data: comments = [] } = useQuery({
    queryKey: ["licensing-task-comments", taskId],
    enabled: open && !!taskId,
    queryFn: async () => {
      const { data, error } = await supabase.from("task_comment").select("id, author_id, body, created_at")
        .eq("task_id", taskId).order("created_at", { ascending: false }).limit(LIMIT);
      if (error) throw new Error(error.message);
      return data || [];
    },
  });
  const { data: events = [] } = useQuery({
    queryKey: ["licensing-task-events", taskId],
    enabled: open && !!taskId,
    queryFn: async () => {
      const { data, error } = await supabase.from("task_event").select("id, actor_id, event, detail, created_at")
        .eq("task_id", taskId).order("created_at", { ascending: false }).limit(LIMIT);
      if (error) throw new Error(error.message);
      return data || [];
    },
  });
  const ids = useMemo(() => [...comments.map((c) => c.author_id), ...events.map((e) => e.actor_id)], [comments, events]);
  const authorLabel = useLicensingAuthorLabel(ids);
  if (!task) return null;
  const isOpen = ["pending", "rework"].includes(task.status);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 flex-wrap">
            {task.title} <Badge variant="secondary">{task.assigned_to ? "Assigned" : "Shared · licensing team"}</Badge>
          </DialogTitle>
          <DialogDescription>
            Licensing review. {isOpen
              ? (task.assigned_to
                  ? `Due ${task.due_date || "—"} · assigned to the item's responsible person.`
                  : `Next review ${task.due_date || "—"} · any one update moves it for everyone.`)
              : `Closed (${task.status === "cancelled" ? "item removed" : "item resolved"}).`}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {isOpen && <Button size="sm" asChild><Link to={licensingItemHref(task, { log: true })}>Log update</Link></Button>}
          <Button size="sm" variant="outline" asChild><Link to={licensingItemHref(task)}>Open item</Link></Button>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">Updates</p>
          {comments.length === 0 ? <p className="text-sm text-muted-foreground">None yet.</p> : (
            <ul className="space-y-2">
              {comments.map((c) => (
                <li key={c.id} className="rounded-md border p-2 text-sm">
                  <p className="text-xs text-muted-foreground">{authorLabel(c.author_id)} · {whenLA(c.created_at)}</p>
                  <p className="whitespace-pre-wrap">{c.body}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium">Activity</p>
          <ul className="text-xs text-muted-foreground space-y-0.5">
            {events.map((e) => (
              <li key={e.id}>{whenLA(e.created_at)} · {authorLabel(e.actor_id)} · {e.detail || e.event}</li>
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}
