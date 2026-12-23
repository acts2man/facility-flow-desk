import React, { useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CheckCircle2, Circle, Upload, ExternalLink, X } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { WRAP_PACKET_DOCS } from "@/lib/wrapPacket";
import { useLeadDocuments } from "@/hooks/useLeadDocuments";
import StorageLink from "@/components/ui/StorageLink";

// DOCS uses { key, label } where key === canonical document_type. An item is
// COMPLETE when a matching lead_document exists OR the manual WrapPacket boolean
// (${key}_completed) is set — the checkbox is kept as a file-less fallback.
// NOTE: leadId here is treated as a resident_id by the WrapPacket entity (the
// assessment phase doesn't have a resolved primary alias yet).
const DOCS = WRAP_PACKET_DOCS.map(d => ({ key: d.type, label: d.label, required: d.required }));
const REQUIRED = DOCS.filter(d => d.required);

export default function WrapPacketChecklist({ leadId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { documents, uploadMutation, deleteMutation } = useLeadDocuments(leadId);
  const fileInputs = useRef({});

  const { data: packets = [] } = useQuery({
    queryKey: ["wrap-packet", leadId],
    queryFn: () => base44.entities.WrapPacket.filter({ resident_id: leadId }),
    enabled: !!leadId,
  });
  const packet = packets[0];

  const createMutation = useMutation({
    mutationFn: (data) => packet
      ? base44.entities.WrapPacket.update(packet.id, data)
      : base44.entities.WrapPacket.create({ resident_id: leadId, ...data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["wrap-packet", leadId] }),
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const toggleDoc = (key, currentVal) => {
    createMutation.mutate({
      [`${key}_completed`]: !currentVal,
      [`${key}_completed_at`]: !currentVal ? new Date().toISOString() : null,
    });
  };

  const docFor = (key) => documents.find(d => d.document_type === key);
  const isComplete = (key) => !!docFor(key) || !!packet?.[`${key}_completed`];
  // Only the required documents count (owner decision 2026-12-15); the Scorecard and discharge paperwork are optional.
  const completedCount = REQUIRED.filter(d => isComplete(d.key)).length;

  const handleFile = (key) => (e) => {
    const file = e.target.files?.[0];
    if (file) uploadMutation.mutate({ file, document_type: key, document_name: file.name });
    e.target.value = ""; // allow re-selecting the same file
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm font-medium">Wrap Packet</CardTitle>
          <Badge className={completedCount === REQUIRED.length ? "bg-emerald-100 text-emerald-700 border-0" : "bg-slate-100 text-slate-600 border-0"}>
            {completedCount}/{REQUIRED.length} required
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {DOCS.map(doc => {
          const file = docFor(doc.key);
          const completed = isComplete(doc.key);
          const manualChecked = !!packet?.[`${doc.key}_completed`];
          return (
            <div key={doc.key} className="space-y-1.5 pb-2 border-b last:border-0 border-border">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Checkbox
                    id={doc.key}
                    checked={manualChecked}
                    onCheckedChange={() => toggleDoc(doc.key, manualChecked)}
                  />
                  <label htmlFor={doc.key} className={`text-sm cursor-pointer ${completed ? "text-foreground" : "text-foreground"}`}>
                    {doc.label}
                  </label>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="file"
                    className="hidden"
                    ref={(el) => { fileInputs.current[doc.key] = el; }}
                    onChange={handleFile(doc.key)}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    disabled={uploadMutation.isPending}
                    onClick={() => fileInputs.current[doc.key]?.click()}
                  >
                    <Upload className="w-3.5 h-3.5 mr-1" />Upload
                  </Button>
                  {completed
                    ? <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    : <Circle className="w-4 h-4 text-muted-foreground" />}
                </div>
              </div>
              {file && (
                <div className="flex items-center justify-between gap-2 pl-6">
                  <StorageLink
                    value={file.file_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-primary hover:underline truncate inline-flex items-center gap-1 min-w-0"
                  >
                    <ExternalLink className="w-3 h-3 shrink-0" />
                    <span className="truncate">{file.document_name}</span>
                  </StorageLink>
                  <button
                    className="text-muted-foreground hover:text-destructive shrink-0"
                    title="Remove document"
                    onClick={() => deleteMutation.mutate(file.id)}
                    disabled={deleteMutation.isPending}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
