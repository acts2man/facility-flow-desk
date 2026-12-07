import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import {
  EXTENSION_REASON_MAX, reasonLength, reasonProblem, dateProblem, explainExtensionError, extensionRoute,
  pendingRequestOf, latestRequestLine, extensionModeNote,
} from "@/lib/taskExtensions";
import { getMyExtensionRequests, getFreeExtensionAvailable, submitExtensionRequest } from "@/lib/taskExtensionsApi";

/**
 * "Ask for more time" for an Administrator Overseer, shown in the task detail's Request change slot.
 * She cannot move the date herself. Her ONE free extension on a task (counted from the request records, so a date an executive moved does
 * not use it up) applies at once when the new date is at most 7 days after the current due date, and the approvers get a heads-up.
 * Any other request (a date more than 7 days out, a task already more than 7 days overdue, or a request after the free one was used)
 * creates an approval task and the date stays until an approver decides it; that request does NOT use up the free extension. A declined
 * request can be asked again. One request waits at a time. The database decides which route it is (the screen only words the form to
 * match, from the same rule: extensionRoute).
 */
export function useMyExtensionRequests(taskId, enabled = true) {
  return useQuery({
    queryKey: ["task-extension-request", taskId],
    enabled: !!taskId && enabled,
    queryFn: () => getMyExtensionRequests(taskId),
    staleTime: 10000,
    initialData: undefined,
    retry: false, // before the migration is applied the table does not exist: behave as "no request", do not hammer
  });
}

/** Her free extension: true / false from the database, null when it cannot say (never guessed from the task's dates). */
export function useFreeExtension(taskId, enabled = true) {
  return useQuery({
    queryKey: ["task-extension-free", taskId],
    enabled: !!taskId && enabled,
    queryFn: () => getFreeExtensionAvailable(taskId),
    staleTime: 10000,
    retry: false,
  });
}

export default function ExtensionRequestPanel({ task, formOpen, onDone }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [newDate, setNewDate] = useState("");
  const [reason, setReason] = useState("");

  const { data: requests = [] } = useMyExtensionRequests(task.id);
  const pending = pendingRequestOf(requests);
  const { data: free } = useFreeExtension(task.id);

  const submit = useMutation({
    mutationFn: () => submitExtensionRequest({ taskId: task.id, newDueDate: newDate, reason: reason.trim() }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["task-extension-request", task.id] });
      qc.invalidateQueries({ queryKey: ["task-extension-free", task.id] });
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-extension-inbox"] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      if (res?.applied) {
        toast({ title: "Due date moved", description: "That used your one extension on the task, so it took effect now. The approvers were told." });
      } else {
        toast({ title: "Request sent", description: "An approver will decide it. The due date does not change until then." });
      }
      setNewDate("");
      setReason("");
      onDone?.();
    },
    onError: (e) => toast({ title: "Request not sent", description: explainExtensionError(e), variant: "destructive" }),
  });

  const today = todayLA();
  const route = extensionRoute(free, newDate, task.due_date);
  const problem = dateProblem(newDate, task.due_date, today) || reasonProblem(reason);
  const statusLine = latestRequestLine(requests);

  if (pending) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="extension-status">
        <span className="font-medium text-foreground">More time:</span> {statusLine}
      </p>
    );
  }
  if (!formOpen) {
    return statusLine ? (
      <p className="text-sm text-muted-foreground" data-testid="extension-status">
        <span className="font-medium text-foreground">More time:</span> {statusLine}
      </p>
    ) : null;
  }

  return (
    <div className="space-y-2" data-testid="extension-form">
      {statusLine && (
        <p className="text-sm text-muted-foreground" data-testid="extension-status">
          <span className="font-medium text-foreground">More time:</span> {statusLine}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm" htmlFor={`ext-date-${task.id}`}>New due date</label>
        <Input
          id={`ext-date-${task.id}`}
          type="date"
          value={newDate}
          min={task.due_date && task.due_date > today ? task.due_date : today}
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
          {route === "now" ? "Move the date" : route === "approval" ? "Send request" : "Send"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground" data-testid="extension-mode-note">{extensionModeNote(free, newDate, task.due_date)}</p>
    </div>
  );
}
