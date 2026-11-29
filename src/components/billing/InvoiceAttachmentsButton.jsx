import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Paperclip, Upload, X, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import StorageLink from "@/components/ui/StorageLink";
import { useCanReadBillingDocuments } from "@/hooks/useCanReadBillingDocuments";

export default function InvoiceAttachmentsButton({ invoice, residentId }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  // Logins outside the billing money seats cannot open (or, since storage stage 2, upload to) billing-documents:
  // the whole paperclip is hidden for them rather than shown with a dead list.
  const canReadBillingDocs = useCanReadBillingDocuments();

  const attachments = invoice.attachment_urls || [];

  const uploadMutation = useMutation({
    mutationFn: async (file) => {
      setUploading(true);
      const ext = file.name.split(".").pop();
      const path = `invoice-attachments/${invoice.id}/${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, file, { upsert: false });
      if (error) throw new Error(error.message);
      const { data: urlData } = supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path);
      const newUrls = [...attachments, urlData.publicUrl];
      await base44.entities.AccountingInvoice.update(invoice.id, { attachment_urls: newUrls });
      return newUrls;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      toast({ title: "Attachment uploaded" });
      setUploading(false);
    },
    onError: (err) => {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
      setUploading(false);
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (url) => {
      const newUrls = attachments.filter(u => u !== url);
      await base44.entities.AccountingInvoice.update(invoice.id, { attachment_urls: newUrls });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      toast({ title: "Attachment removed" });
    },
  });

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) uploadMutation.mutate(file);
    e.target.value = "";
  };

  const getFileName = (url) => {
    try { return decodeURIComponent(url.split("/").pop().split("?")[0]); } catch { return "File"; }
  };

  if (!canReadBillingDocs) return null;

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 text-xs gap-1 px-2"
        onClick={() => setOpen(true)}
      >
        <Paperclip className="w-3 h-3" />
        {attachments.length > 0 && (
          <Badge className="bg-primary/10 text-primary border-0 text-xs px-1 py-0 h-4">{attachments.length}</Badge>
        )}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">Attachments — {invoice.number || "Invoice"}</DialogTitle>
          </DialogHeader>

          <div className="space-y-2">
            {attachments.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">No attachments yet.</p>
            ) : (
              attachments.map((url, i) => (
                <div key={i} className="flex items-center gap-2 p-2 rounded-lg border text-xs">
                  <Paperclip className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                  <span className="flex-1 truncate">{getFileName(url)}</span>
                  <StorageLink value={url} className="text-primary hover:underline">
                    <ExternalLink className="w-3.5 h-3.5" />
                  </StorageLink>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 text-destructive hover:text-destructive"
                    onClick={() => removeMutation.mutate(url)}
                  >
                    <X className="w-3 h-3" />
                  </Button>
                </div>
              ))
            )}

            <label className="flex items-center gap-2 p-2 rounded-lg border border-dashed cursor-pointer hover:bg-muted/30 transition-colors">
              <Upload className="w-4 h-4 text-muted-foreground" />
              <span className="text-xs text-muted-foreground">{uploading ? "Uploading..." : "Upload receipt, PDF, or document"}</span>
              <input type="file" className="hidden" accept="image/*,.pdf" onChange={handleFileChange} disabled={uploading} />
            </label>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}