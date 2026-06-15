import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useToast } from "@/components/ui/use-toast";
import { useActor } from "@/hooks/useActor";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";

// Read + write helper for lead_document rows. Mirrors the resident
// DocumentsSection upload pattern: upload the file to Supabase Storage (under
// <lead_id>/...), then create a LeadDocument row. key_findings / extracted_text
// / review_status are intentionally left unset (future hook).
export function useLeadDocuments(leadId) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user } = useActor();

  const { data: documents = [], isLoading } = useQuery({
    queryKey: ["lead-docs", leadId],
    queryFn: () => base44.entities.LeadDocument.filter({ lead_id: leadId }),
    enabled: !!leadId,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ["lead-docs", leadId] });

  const uploadMutation = useMutation({
    mutationFn: async ({ file, document_type, document_name }) => {
      if (!file) throw new Error("No file selected");
      const up = await uploadFileToSupabase(file, "uploadLeadDocument", { lead_id: leadId });
      if (!up.success) throw new Error(up.error || "Upload failed — no URL returned");
      return base44.entities.LeadDocument.create({
        lead_id: leadId,
        document_type,
        document_name: document_name || file.name,
        file_url: up.file_url,
        storage_path: up.storage_path,
        uploaded_at: new Date().toISOString(),
        uploaded_by: user?.full_name || user?.email || null,
      });
    },
    onSuccess: () => { invalidate(); toast({ title: "Document uploaded" }); },
    onError: (err) => toast({ title: "Upload failed", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (docId) => base44.entities.LeadDocument.delete(docId),
    onSuccess: () => { invalidate(); toast({ title: "Document removed" }); },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return { documents, isLoading, uploadMutation, deleteMutation };
}
