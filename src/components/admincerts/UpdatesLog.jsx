import React, { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { formatDateTimePT } from "@/lib/timezone";
import { makeLicensingAuthorLabel } from "@/lib/licensingItems";
import { listAuthorDirectory } from "@/lib/licensingItemsData";
import { listUpdates, addUpdate } from "@/lib/adminCertificatesData";
import { ADMIN_CERT_KEY } from "@/hooks/useAdminCertData";
import { useQueryClient } from "@tanstack/react-query";

/**
 * Dated updates for one certificate, newest first. Add-only: there is no edit or delete. The author and time are stamped
 * by the database. Author names use the same rule as the Licensing log (a system-role login shows as "CRM Admin").
 */
export default function UpdatesLog({ certificateId }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const key = [ADMIN_CERT_KEY, "updates", certificateId];
  const { data: rows = [], isLoading } = useQuery({ queryKey: key, queryFn: () => listUpdates(certificateId) });
  const ids = [...new Set(rows.map((r) => r.created_by).filter(Boolean))].sort();
  const { data: dir } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "authors", ids.join(",")],
    queryFn: () => listAuthorDirectory(ids),
    enabled: ids.length > 0,
    staleTime: 10 * 60 * 1000,
  });
  const authorLabel = makeLicensingAuthorLabel(dir?.userById || {}, dir?.roleRows || []);
  const add = useMutation({
    mutationFn: () => addUpdate(certificateId, note),
    onSuccess: () => { setNote(""); qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast({ title: "Could not add the note", description: e.message, variant: "destructive" }),
  });
  return (
    <div data-testid="updates-log">
      <div className="flex gap-2 items-start mb-3">
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a dated note" aria-label="New update note" />
        <Button onClick={() => add.mutate()} disabled={!note.trim() || add.isPending}>Add note</Button>
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {!isLoading && rows.length === 0 && <p className="text-sm text-muted-foreground">No updates yet.</p>}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.id} className="rounded-md border p-2 text-sm">
            <div className="text-xs text-muted-foreground">{formatDateTimePT(r.created_at)} PT · {authorLabel(r.created_by)}</div>
            <div className="whitespace-pre-wrap">{r.note}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The three newest dated notes, shown on the certificate card so nobody has to open the Updates tab to see them. */
export function LatestUpdates({ certificateId }) {
  const { data: rows = [] } = useQuery({ queryKey: [ADMIN_CERT_KEY, "updates", certificateId], queryFn: () => listUpdates(certificateId) });
  const ids = [...new Set(rows.slice(0, 3).map((r) => r.created_by).filter(Boolean))].sort();
  const { data: dir } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "authors", ids.join(",")],
    queryFn: () => listAuthorDirectory(ids),
    enabled: ids.length > 0,
    staleTime: 10 * 60 * 1000,
  });
  const authorLabel = makeLicensingAuthorLabel(dir?.userById || {}, dir?.roleRows || []);
  if (rows.length === 0) return null;
  return (
    <div className="rounded-md border p-3 text-sm" data-testid="latest-updates">
      <div className="font-medium mb-1">Latest notes</div>
      <ul className="space-y-1">
        {rows.slice(0, 3).map((r) => (
          <li key={r.id}>
            <span className="text-xs text-muted-foreground">{formatDateTimePT(r.created_at)} PT · {authorLabel(r.created_by)}: </span>
            <span className="whitespace-pre-wrap">{r.note}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground mt-1">All notes, and a box to add one, are in the Updates tab below.</p>
    </div>
  );
}
