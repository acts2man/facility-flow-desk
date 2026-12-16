import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { listExtensionInbox, decideExtensionRequest } from "@/lib/taskExtensionsApi";
import { explainExtensionError } from "@/lib/taskExtensions";

/**
 * Requests for more time waiting on THIS login (a Team Lead, the Home Director, the Operations seat, or the executive tier).
 * The database decides who is an approver and who sees what (task_extension_inbox); this card shows nothing when the list is empty,
 * so every other login's Tasks page is exactly as it was. Approve applies the new date from the database; decline needs a reason.
 */
export default function ExtensionInboxCard() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [declining, setDeclining] = useState(null); // request id
  const [note, setNote] = useState("");

  const { data: rows = [] } = useQuery({
    queryKey: ["task-extension-inbox"],
    queryFn: listExtensionInbox,
    staleTime: 15000,
    retry: false, // before the migration is applied the function does not exist: show nothing, do not hammer
  });

  const decide = useMutation({
    mutationFn: ({ requestId, decision, text }) => decideExtensionRequest({ requestId, decision, note: text }),
    onSuccess: (res, vars) => {
      qc.invalidateQueries({ queryKey: ["task-extension-inbox"] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["task-thread"] });
      qc.invalidateQueries({ queryKey: ["task-extension-request"] });
      if (!res.claimed) {
        toast({ title: "Already decided", description: `Someone else already ${res.status || "decided"} this request.` });
      } else {
        toast({ title: vars.decision === "approved" ? "Extension approved" : "Extension declined" });
      }
      setDeclining(null);
      setNote("");
    },
    onError: (e) => toast({ title: "Not done", description: explainExtensionError(e), variant: "destructive" }),
  });

  if (!rows.length) return null;

  return (
    <Card className="mb-4 border-amber-200" data-testid="extension-inbox">
      <CardContent className="space-y-3 p-4">
        <div className="flex items-center gap-2 font-medium">
          <CalendarClock className="h-4 w-4 text-amber-600" />
          Requests for more time ({rows.length})
        </div>
        {rows.map((r) => (
          <div key={r.request_id} className="rounded-md border p-3 text-sm space-y-2">
            <div>
              <span className="font-medium">{r.requester_name || "An overseer"}</span> asks to move
              {" "}<span className="font-medium">{r.task_title}</span> from {r.previous_due_date} to{" "}
              <span className="font-medium">{r.requested_due_date}</span>.
            </div>
            <p className="text-muted-foreground whitespace-pre-wrap">{r.reason}</p>
            {declining === r.request_id ? (
              <div className="flex items-center gap-2">
                <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why are you declining? (required)" className="h-9 text-sm" />
                <Button
                  size="sm" variant="outline"
                  disabled={decide.isPending || !note.trim()}
                  onClick={() => decide.mutate({ requestId: r.request_id, decision: "declined", text: note.trim() })}
                >
                  Send decline
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setDeclining(null); setNote(""); }}>Cancel</Button>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button
                  size="sm" disabled={decide.isPending}
                  onClick={() => decide.mutate({ requestId: r.request_id, decision: "approved", text: null })}
                >
                  Approve
                </Button>
                <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => setDeclining(r.request_id)}>
                  Decline
                </Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
