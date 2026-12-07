import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import {
  EXTENSION_REASON_MAX, reasonLength, reasonProblem, dateProblem, requestStatusLine, explainExtensionError,
} from "@/lib/taskExtensions";
import { getMyExtensionRequest, submitExtensionRequest } from "@/lib/taskExtensionsApi";

/**
 * "Ask for more time" for an Administrator Overseer, shown in the task detail's Request change slot.
 * One request per task, ever (the database refuses a second). She cannot move the date herself: the form only files a request, and an
 * approver (Team Lead, Home Director or the Operations seat) decides it. Nothing on the task changes until then.
 *
 * `open` is false when the slot is closed; the status line still shows once a request exists.
 */
export function useMyExtensionRequest(taskId, enabled = true) {
  return useQuery({
    queryKey: ["task-extension-request", taskId],
    enabled: !!taskId && enabled,
    queryFn: () => getMyExtensionRequest(taskId),
    staleTime: 10000,
    retry: false, // before the migration is applied the table does not exist: behave as "no request", do not hammer
  });
}

export default function ExtensionRequestPanel({ task, formOpen, onDone }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [newDate, setNewDate] = useState("");
  const [reason, setReason] = useState("");

  const { data: request = null } = useMyExtensionRequest(task.id);

  const submit = useMutation({
    mutationFn: () => submitExtensionRequest({ taskId: task.id, newDueDate: newDate, reason: reason.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["task-extension-request", task.id] });
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-extension-inbox"] });
      toast({ title: "Request sent", description: "An approver will decide it. The due date does not change until then." });
      setNewDate("");
      setReason("");
      onDone?.();
    },
    onError: (e) => toast({ title: "Request not sent", description: explainExtensionError(e), variant: "destructive" }),
  });

  const today = todayLA();
  const problem = dateProblem(newDate, task.due_date, today) || reasonProblem(reason);
  const statusLine = requestStatusLine(request);

  if (request) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="extension-status">
        <span className="font-medium text-foreground">More time:</span> {statusLine}
      </p>
    );
  }
  if (!formOpen) return null;

  return (
    <div className="space-y-2" data-testid="extension-form">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm" htmlFor={`ext-date-${task.id}`}>New due date</label>
        <Input
          id={`ext-date-${task.id}`}
          type="date"
          value={newDate}
          min={task.due_date || today}
          onChange={(e) => setNewDate(e.target.value)}
          className="h-9 w-44 text-sm"
        />
        <span className="text-xs text-muted-foreground">Now due {task.due_date}</span>
      </div>
      <Textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Why do you need more time? (required)"
        rows={3}
        className="text-sm"
      />
      <div className="flex items-center justify-between gap-2">
        <p className={`text-xs ${problem ? "text-muted-foreground" : "text-emerald-700"}`}>
          {problem || "Ready to send."} <span className="tabular-nums">({reasonLength(reason)}/{EXTENSION_REASON_MAX})</span>
        </p>
        <Button size="sm" disabled={!!problem || submit.isPending} onClick={() => submit.mutate()}>
          Send request
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        You can ask once for each task. The date does not change until an approver says yes.
      </p>
    </div>
  );
}
