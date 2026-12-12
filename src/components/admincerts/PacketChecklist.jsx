import React, { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { PACKET_LISTS, packetState, packetChanges } from "@/lib/adminCertificates";
import { savePacketItems } from "@/lib/adminCertificatesData";
import { useInvalidateAdminCert } from "@/hooks/useAdminCertData";

function ChecklistList({ list, certificateId, rows }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const def = PACKET_LISTS[list];
  const stored = packetState(rows, list);
  const [wanted, setWanted] = useState(stored);
  // Re-sync when the stored rows change (after a save or a refresh).
  const storedKey = JSON.stringify(stored);
  useEffect(() => { setWanted(stored); }, [storedKey]);
  const changes = packetChanges(rows, list, wanted, new Date().toISOString());
  const save = useMutation({
    mutationFn: () => savePacketItems(certificateId, packetChanges(rows, list, wanted, new Date().toISOString())),
    onSuccess: () => { invalidate(); toast({ title: `${def.title} checklist saved` }); },
    onError: (e) => toast({ title: "Could not save the checklist", description: e.message, variant: "destructive" }),
  });
  return (
    <div className="rounded-md border p-3" data-testid={`packet-${list}`}>
      <h4 className="text-sm font-semibold mb-2">{def.title}</h4>
      <ul className="space-y-1.5">
        {def.items.map((i) => (
          <li key={i.key}>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox className="mt-0.5" checked={!!wanted[i.key]} onCheckedChange={(v) => setWanted({ ...wanted, [i.key]: v === true })} aria-label={`${def.title}: ${i.label}`} />
              <span>
                {i.label}
                <span className="ml-2 font-mono text-[11px] text-muted-foreground">{i.key}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-center gap-3">
        <Button size="sm" onClick={() => save.mutate()} disabled={changes.length === 0 || save.isPending}>{save.isPending ? "Saving…" : "Save checklist"}</Button>
        {changes.length > 0 && <span className="text-xs text-muted-foreground">{changes.length} unsaved change{changes.length > 1 ? "s" : ""}</span>}
      </div>
    </div>
  );
}

/** The two packet checklists (new certificate / renewal) for one certificate. */
export default function PacketChecklist({ certificateId, rows }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <ChecklistList list="new" certificateId={certificateId} rows={rows} />
      <ChecklistList list="renewal" certificateId={certificateId} rows={rows} />
    </div>
  );
}
