import React, { useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlertTriangle, Paperclip } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import EmptyState from "@/components/EmptyState";
import StorageLink from "@/components/ui/StorageLink";
import { getSignedUrlForPath } from "@/lib/facilityDocumentsData";
import Lic624Button from "@/components/residents/Lic624Button";
import { incidentsForResident, otherResidentNames, scanFilesOf } from "@/lib/incidentReports";

// Incident reports about this resident (as the main resident or one of several), with a place to attach a scanned
// or signed copy. Shown only to seats that can already read incident reports (canViewIncidentReports); the database
// enforces the same list. Nothing is generated or auto-saved here.
export default function ResidentIncidentsTab({ residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const fileRef = useRef(null);
  const [attachFor, setAttachFor] = useState(null);

  const { data: incidents = [], isLoading } = useQuery({
    queryKey: ["incidents-by-resident", residentId],
    queryFn: async () => {
      // client_profile_id OR involved_resident_ids contains this resident
      const { data, error } = await supabase
        .from("incident_report")
        .select("*")
        .or(`client_profile_id.eq.${residentId},involved_resident_ids.cs.{${residentId}}`)
        .order("reported_at", { ascending: false });
      if (error) throw error;
      return incidentsForResident(data, residentId);
    },
    enabled: !!residentId,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "names-for-incidents"],
    queryFn: () => base44.entities.Resident.list(),
    enabled: incidents.some((i) => (i.involved_resident_ids || []).length > 0),
  });

  // Paper reports imported from Trello as home documents and linked to this resident by exact name + home.
  const { data: paperDocs = [] } = useQuery({
    queryKey: ["incident-paper-docs", residentId],
    queryFn: async () => {
      const { data, error } = await supabase.from("facility_document")
        .select("id,title,file_name,storage_path,uploaded_at").eq("linked_resident_id", String(residentId)).order("uploaded_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!residentId,
    retry: false,
  });
  const openPaper = async (path) => {
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const url = await getSignedUrlForPath(path, 300);
      if (tab) tab.location.href = url; else window.location.assign(url);
    } catch (e) {
      if (tab) tab.close();
      toast({ title: "Could not open the file", description: e?.message || String(e), variant: "destructive" });
    }
  };

  const attach = useMutation({
    mutationFn: async ({ inc, file }) => {
      const up = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
      if (!up.success || !up.file_url) throw new Error(up.error || "Upload failed - no URL returned");
      const files = [...scanFilesOf(inc), { file_url: up.file_url, name: file.name, uploaded_at: new Date().toISOString() }];
      await base44.entities.IncidentReport.update(inc.id, { scan_files: files });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incidents-by-resident", residentId] });
      qc.invalidateQueries({ queryKey: ["incidents"] });
      toast({ title: "Copy attached" });
    },
    onError: (e) => toast({ title: "Could not attach", description: e.message, variant: "destructive" }),
  });

  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  return (
    <div className="space-y-3">
      <input ref={fileRef} type="file" accept="application/pdf,image/*" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f && attachFor) attach.mutate({ inc: attachFor, file: f }); }} />
      {paperDocs.length > 0 && (
        <Card><CardContent className="p-4 space-y-1">
          <p className="text-sm font-medium">Paper reports from Trello</p>
          {paperDocs.map((d) => (
            <button key={d.id} type="button" onClick={() => openPaper(d.storage_path)} className="flex items-center gap-1 text-xs text-primary underline">
              <Paperclip className="w-3 h-3" />{(d.title || d.file_name || "Report").replace(/ \(from Trello\)$/, "")}
            </button>
          ))}
        </CardContent></Card>
      )}
      {incidents.length === 0 && paperDocs.length === 0 ? (
        <EmptyState icon={AlertTriangle} title="No incident reports on file" description="Reports filed for this resident, alone or with others, show here." />
      ) : incidents.length === 0 ? null : incidents.map((inc) => {
        const others = otherResidentNames(inc, residentId, residents);
        const files = scanFilesOf(inc);
        return (
          <Card key={inc.id}>
            <CardContent className="p-4 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <Badge variant="outline" className="text-xs">{inc.incident_type}</Badge>
                <Badge variant="secondary" className="text-xs">{inc.status}</Badge>
                <span className="text-xs text-muted-foreground">{inc.reported_at ? format(new Date(inc.reported_at), "MMM d, yyyy h:mm a") : "—"}</span>
              </div>
              <p className="text-sm">{inc.description}</p>
              {others.length > 0 && <p className="text-xs text-muted-foreground">Also involved: {others.join(", ")}</p>}
              <div className="flex items-center gap-3 flex-wrap text-xs">
                {files.map((f, i) => (
                  <StorageLink key={i} value={f.file_url} className="inline-flex items-center gap-1 text-primary underline">
                    <Paperclip className="w-3 h-3" />{f.name || "Attached copy"}
                  </StorageLink>
                ))}
                <Lic624Button incident={inc} />
                <Button size="sm" variant="outline" className="h-7" disabled={attach.isPending}
                  onClick={() => { setAttachFor(inc); setTimeout(() => fileRef.current?.click(), 0); }}>
                  {attach.isPending && attachFor?.id === inc.id ? "Attaching…" : "Attach scanned or signed copy"}
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
