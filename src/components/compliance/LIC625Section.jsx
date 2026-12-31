import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { differenceInDays, format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertTriangle, CheckCircle2, XCircle, Clock, Plus, RefreshCw, FileUp, ExternalLink } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import ScanDocumentButton from "@/components/scan/ScanDocumentButton";
import StorageLink from "@/components/ui/StorageLink";

function getExpirationStatus(dateStr) {
  if (!dateStr) return null;
  const days = differenceInDays(parseISO(dateStr), new Date());
  if (days < 0)   return { label: "Expired",       color: "bg-red-100 text-red-700 border-red-200",       icon: XCircle,       days };
  if (days <= 3)  return { label: "Critical",       color: "bg-red-100 text-red-700 border-red-200",       icon: AlertTriangle, days };
  if (days <= 14) return { label: "Expiring Soon",  color: "bg-amber-100 text-amber-700 border-amber-200", icon: AlertTriangle, days };
  if (days <= 30) return { label: "Expiring Soon",  color: "bg-amber-100 text-amber-700 border-amber-200", icon: Clock,         days };
  return               { label: "Active",           color: "bg-green-100 text-green-700 border-green-200", icon: CheckCircle2,  days };
}

export default function LIC625Section({ residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [editOpen, setEditOpen]     = useState(false);
  const [renewOpen, setRenewOpen]   = useState(false);
  const [editForm, setEditForm]     = useState({ expiration_date: "" });
  const [renewForm, setRenewForm]   = useState({ expiration_date: "", file: null });
  const [uploading, setUploading]   = useState(false);

  const { data: records = [] } = useQuery({
    queryKey: ["lic625", residentId],
    queryFn: () => base44.entities.LIC625Record.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const latest = records.sort((a, b) => new Date(b.created_date) - new Date(a.created_date))[0];
  const statusInfo = getExpirationStatus(latest?.expiration_date);

  // Save / update expiration date only
  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!editForm.expiration_date) throw new Error("Expiration date is required.");
      const days = differenceInDays(parseISO(editForm.expiration_date), new Date());
      const status = days < 0 ? "expired" : days <= 30 ? "expiring_soon" : "active";
      if (latest) {
        return base44.entities.LIC625Record.update(latest.id, { expiration_date: editForm.expiration_date, status });
      }
      return base44.entities.LIC625Record.create({ resident_id: residentId, expiration_date: editForm.expiration_date, status });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lic625", residentId] });
      setEditOpen(false);
      toast({ title: "LIC 625 updated" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Renew: upload document + set new expiry date
  const renewMutation = useMutation({
    mutationFn: async () => {
      if (!renewForm.expiration_date) throw new Error("New expiration date is required.");
      if (!renewForm.file) throw new Error("Please scan and upload the new LIC 625 document.");

      setUploading(true);
      let document_url;
      let document_id;
      try {
        const up = await uploadFileToSupabase(renewForm.file, "uploadResidentDocument", { resident_id: residentId });
        if (!up.success || !up.file_url) throw new Error(up.error || "Upload returned no URL");
        document_url = up.file_url;
        // Also record it as a ResidentDocument so it shows on the Documents tab.
        const doc = await base44.entities.ResidentDocument.create({
          resident_id: residentId,
          document_type: "lic_625",
          document_name: `LIC 625 — ${renewForm.file.name}`,
          file_url: document_url,
          uploaded_at: new Date().toISOString(),
        });
        document_id = doc?.id;
      } finally {
        setUploading(false);
      }

      const days = differenceInDays(parseISO(renewForm.expiration_date), new Date());
      const status = days < 0 ? "expired" : days <= 30 ? "expiring_soon" : "renewed";

      if (latest) {
        return base44.entities.LIC625Record.update(latest.id, {
          expiration_date: renewForm.expiration_date,
          document_url,
          document_id,
          status,
          renewed_at: new Date().toISOString(),
        });
      }
      return base44.entities.LIC625Record.create({
        resident_id: residentId,
        expiration_date: renewForm.expiration_date,
        document_url,
        document_id,
        status,
        renewed_at: new Date().toISOString(),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lic625", residentId] });
      setRenewOpen(false);
      setRenewForm({ expiration_date: "", file: null });
      toast({ title: "LIC 625 renewed and document uploaded" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between max-md:flex-col max-md:items-start max-md:gap-2">
            <CardTitle className="text-base">LIC 625 Status</CardTitle>
            <div className="flex gap-2 flex-wrap">
              {latest && (
                <Button
                  size="sm"
                  variant="outline"
                  className="text-emerald-700 border-emerald-300 hover:bg-emerald-50"
                  onClick={() => { setRenewForm({ expiration_date: "", file: null }); setRenewOpen(true); }}
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" />Renew + Upload
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => { setEditForm({ expiration_date: latest?.expiration_date || "" }); setEditOpen(true); }}
              >
                <Plus className="w-3.5 h-3.5 mr-1.5" />{latest ? "Update Date" : "Add"}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {!latest ? (
            <p className="text-sm text-muted-foreground">No LIC 625 on file. Add an expiration date to begin tracking.</p>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-3 flex-wrap">
                {statusInfo && (() => {
                  const Icon = statusInfo.icon;
                  return (
                    <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-medium border ${statusInfo.color}`}>
                      <Icon className="w-4 h-4" />
                      {statusInfo.label}
                    </span>
                  );
                })()}
                <span className="text-sm text-muted-foreground">
                  Expires: <span className="font-medium text-foreground">{format(parseISO(latest.expiration_date), "MMM d, yyyy")}</span>
                </span>
                {statusInfo && (
                  <span className="text-sm text-muted-foreground">
                    ({statusInfo.days >= 0 ? `${statusInfo.days} days remaining` : `${Math.abs(statusInfo.days)} days overdue`})
                  </span>
                )}
                {latest.status === "renewed" && (
                  <Badge className="bg-emerald-100 text-emerald-700 text-xs flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" />Renewed
                  </Badge>
                )}
              </div>

              {/* Uploaded document link */}
              {latest.document_url && (
                <div className="flex items-center gap-2 p-2 bg-muted/40 rounded-md">
                  <FileUp className="w-4 h-4 text-muted-foreground shrink-0" />
                  <span className="text-xs text-muted-foreground">Signed document on file</span>
                  {latest.renewed_at && (
                    <span className="text-xs text-muted-foreground">· Uploaded {format(new Date(latest.renewed_at), "MMM d, yyyy")}</span>
                  )}
                  <StorageLink
                    value={latest.document_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-auto text-xs text-primary flex items-center gap-1 hover:underline"
                  >
                    View <ExternalLink className="w-3 h-3" />
                  </StorageLink>
                </div>
              )}

              {!latest.document_url && (
                <div className="flex items-center gap-2 p-2 bg-amber-50 border border-amber-200 rounded-md">
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                  <span className="text-xs text-amber-700">No signed document uploaded — use "Renew + Upload" to attach the scanned copy.</span>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Renew + Upload Dialog */}
      <Dialog open={renewOpen} onOpenChange={(v) => { setRenewOpen(v); if (!v) setRenewForm({ expiration_date: "", file: null }); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Renew LIC 625</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Upload the scanned LIC 625 document and set the new expiration date.
            </p>
            <div>
              <Label>Scanned LIC 625 Document *</Label>
              <Input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                className="mt-1"
                onChange={e => setRenewForm(f => ({ ...f, file: e.target.files?.[0] || null }))}
              />
              <ScanDocumentButton label="LIC 625" onFile={(file) => setRenewForm(f => ({ ...f, file }))} />
              {renewForm.file && (
                <p className="text-xs text-muted-foreground mt-1">{renewForm.file.name}</p>
              )}
            </div>
            <div>
              <Label>New Expiration Date *</Label>
              <Input
                type="date"
                className="mt-1"
                value={renewForm.expiration_date}
                onChange={e => setRenewForm(f => ({ ...f, expiration_date: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenewOpen(false)}>Cancel</Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              onClick={() => renewMutation.mutate()}
              disabled={!renewForm.expiration_date || !renewForm.file || renewMutation.isPending || uploading}
            >
              {renewMutation.isPending || uploading ? "Uploading..." : "Confirm Renewal"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Date Only Dialog */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{latest ? "Update LIC 625 Date" : "Add LIC 625"}</DialogTitle></DialogHeader>
          <div>
            <Label>Expiration Date *</Label>
            <Input type="date" className="mt-1" value={editForm.expiration_date} onChange={e => setEditForm({ expiration_date: e.target.value })} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate()} disabled={!editForm.expiration_date || saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}