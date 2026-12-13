import React, { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { canViewPermitsProjects } from "@/lib/permissions";
import { PACKET_LISTS, packetState, packetChanges, listsFromTemplate } from "@/lib/adminCertificates";
import { savePacketItems, listPacketTemplate } from "@/lib/adminCertificatesData";
import { ADMIN_CERT_KEY, useInvalidateAdminCert } from "@/hooks/useAdminCertData";
import PacketTemplateEditor from "@/components/admincerts/PacketTemplateEditor";

function ChecklistList({ list, certificateId, rows, lists }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const def = lists[list];
  const stored = packetState(rows, list, lists);
  const [wanted, setWanted] = useState(stored);
  // Re-sync when the stored rows change (after a save or a refresh).
  const storedKey = JSON.stringify(stored);
  useEffect(() => { setWanted(stored); }, [storedKey]);
  const changes = packetChanges(rows, list, wanted, new Date().toISOString(), lists);
  const save = useMutation({
    mutationFn: () => savePacketItems(certificateId, packetChanges(rows, list, wanted, new Date().toISOString(), lists)),
    onSuccess: () => { invalidate(); toast({ title: `${def.title} checklist saved` }); },
    onError: (e) => toast({ title: "Could not save the checklist", description: e.message, variant: "destructive" }),
  });
  return (
    <div className="rounded-md border p-3" data-testid={`packet-${list}`}>
      <h4 className="text-sm font-semibold mb-2">{PACKET_LISTS[list].title}</h4>
      <ul className="space-y-1.5">
        {def.items.map((i) => (
          <li key={i.key}>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox className="mt-0.5" checked={!!wanted[i.key]} onCheckedChange={(v) => setWanted({ ...wanted, [i.key]: v === true })} aria-label={`${PACKET_LISTS[list].title}: ${i.label}`} />
              <span>{i.label}</span>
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

/**
 * The two packet checklists (new certificate / renewal) for one certificate. The items come from the checklist table
 * (hidden ones left out); if the table cannot be read the original built-in list is shown instead, so a certificate's
 * checklist is never blank. An executive also gets "Edit checklist".
 */
export default function PacketChecklist({ certificateId, rows }) {
  const { functionalRole } = useAuth();
  const isExec = canViewPermitsProjects(functionalRole);
  const [editing, setEditing] = useState(false);
  const { data: template, isError } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "packet-template"],
    queryFn: listPacketTemplate,
    retry: false,
    staleTime: 60 * 1000,
  });
  const usingTemplate = !!template && !isError;
  const lists = usingTemplate ? listsFromTemplate(template) : PACKET_LISTS;
  return (
    <div className="space-y-2">
      {isExec && usingTemplate && !editing && (
        <div className="flex justify-end">
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit checklist</Button>
        </div>
      )}
      {isExec && usingTemplate && editing && (
        <PacketTemplateEditor lists={listsFromTemplate(template, { includeHidden: true })} onDone={() => setEditing(false)} />
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <ChecklistList list="new" certificateId={certificateId} rows={rows} lists={lists} />
        <ChecklistList list="renewal" certificateId={certificateId} rows={rows} lists={lists} />
      </div>
    </div>
  );
}
