import React, { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { formatSessionTime, sessionKindLabel, sessionStatusLabel } from "@/lib/adminCertificates";
import { updateSession } from "@/lib/adminCertificatesData";
import { useInvalidateAdminCert } from "@/hooks/useAdminCertData";
import SessionDialog from "@/components/admincerts/SessionDialog";

const STATUS_TONE = {
  booked: "bg-blue-50 text-blue-700 border-blue-200",
  done: "bg-emerald-50 text-emerald-700 border-emerald-200",
  moved: "bg-amber-50 text-amber-700 border-amber-200",
  cancelled: "bg-gray-100 text-gray-500 border-gray-200",
};

/**
 * Sessions list with add / edit / cancel / mark moved / mark done.
 * `rows` are sessions; `certificateOptions` is [{ id, label }]; `labelFor(session)` names the person.
 * `fixedCertificateId` locks new sessions to one certificate (the per-certificate list).
 */
export default function SessionsTable({ rows, certificateOptions, labelFor, fixedCertificateId = null }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const [dialog, setDialog] = useState({ open: false, session: null });
  const setStatus = useMutation({
    mutationFn: ({ id, status }) => updateSession(id, { status }),
    onSuccess: () => invalidate(),
    onError: (e) => toast({ title: "Could not change the session", description: e.message, variant: "destructive" }),
  });
  const sorted = [...rows].sort((a, b) => new Date(b.start_at) - new Date(a.start_at));
  return (
    <div>
      <div className="flex justify-end mb-2">
        <Button size="sm" className="gap-1.5" onClick={() => setDialog({ open: true, session: null })}><Plus className="w-4 h-4" /> Add session</Button>
      </div>
      <div className="rounded-md border bg-card overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When (Pacific)</TableHead>
              <TableHead>Kind</TableHead>
              {!fixedCertificateId && <TableHead>Person</TableHead>}
              <TableHead>Title / location</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.length === 0 && <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-6">No sessions yet.</TableCell></TableRow>}
            {sorted.map((s) => (
              <TableRow key={s.id} data-testid="session-row">
                <TableCell className="whitespace-nowrap">{formatSessionTime(s.start_at)}</TableCell>
                <TableCell>{sessionKindLabel(s.kind)}</TableCell>
                {!fixedCertificateId && <TableCell>{labelFor(s)}</TableCell>}
                <TableCell>{[s.title, s.location].filter(Boolean).join(" · ") || <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell><Badge variant="outline" className={STATUS_TONE[s.status] || ""}>{sessionStatusLabel(s.status)}</Badge></TableCell>
                <TableCell className="text-right whitespace-nowrap space-x-1">
                  <Button size="sm" variant="ghost" onClick={() => setDialog({ open: true, session: s })}>Edit</Button>
                  {s.status === "booked" && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setStatus.mutate({ id: s.id, status: "done" })}>Mark done</Button>
                      <Button size="sm" variant="ghost" onClick={() => setStatus.mutate({ id: s.id, status: "moved" })}>Mark moved</Button>
                      <Button size="sm" variant="ghost" className="text-red-600" onClick={() => setStatus.mutate({ id: s.id, status: "cancelled" })}>Cancel</Button>
                    </>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <SessionDialog
        open={dialog.open}
        onOpenChange={(o) => setDialog((d) => ({ ...d, open: o }))}
        session={dialog.session}
        certificates={certificateOptions}
        fixedCertificateId={fixedCertificateId}
      />
    </div>
  );
}
