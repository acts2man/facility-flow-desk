import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Plus, Pencil, RefreshCw, FileUp, ExternalLink } from "lucide-react";
import StorageLink from "@/components/ui/StorageLink";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import ScanDocumentButton from "@/components/scan/ScanDocumentButton";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { tbExpirationStatus, tbFormError, tbSortedRecords, tbResultLabel, tbResultOptions, tbOneYearLater } from "@/lib/tbTest";

const EMPTY = { test_date: "", expiration_date: "", result: "", file: null };

// Resident TB test: date the test was read, expiration date, positive / negative, scanned document (renewed every year). Sits with LIC 602 / 603 / 625 on the Compliance tab.
export default function TbTestSection({ residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [renewing, setRenewing] = useState(false);
  const [form, setForm] = useState(EMPTY);

  const { data: records = [] } = useQuery({
    queryKey: ["tb-test", residentId],
    queryFn: () => base44.entities.TbTestRecord.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const sorted = tbSortedRecords(records);
  const latest = sorted[0];
  const status = tbExpirationStatus(latest, todayLA());

  const saveMutation = useMutation({
    mutationFn: async () => {
      const err = tbFormError(form);
      if (err) throw new Error(err);
      if (renewing && !form.file) throw new Error("Upload the scanned TB test document.");
      const payload = { test_date: form.test_date, expiration_date: form.expiration_date, result: form.result };
      if (form.file) {
        const up = await uploadFileToSupabase(form.file, "uploadResidentDocument", { resident_id: residentId });
        if (!up.success || !up.file_url) throw new Error(up.error || "Upload returned no URL");
        const doc = await base44.entities.ResidentDocument.create({
          resident_id: residentId,
          document_type: "tb_test",
          document_name: `TB Test — ${form.file.name}`,
          file_url: up.file_url,
          uploaded_at: new Date().toISOString(),
        });
        payload.document_url = up.file_url;
        payload.document_id = doc?.id ? String(doc.id) : null;
      }
      if (editingId) return base44.entities.TbTestRecord.update(editingId, { ...payload, updated_at: new Date().toISOString() });
      return base44.entities.TbTestRecord.create({ resident_id: residentId, ...payload });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tb-test", residentId] });
      setOpen(false);
      toast({ title: "TB test saved" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const openNew = (renew = false) => { setEditingId(null); setRenewing(renew); setForm(EMPTY); setOpen(true); };
  const openEdit = (r) => {
    setEditingId(r.id);
    setRenewing(false);
    setForm({ test_date: r.test_date || "", expiration_date: r.expiration_date || "", result: r.result || "", file: null });
    setOpen(true);
  };
  const fmt = (d) => (d ? format(parseISO(d), "MMM d, yyyy") : "-");
  const resultBadge = (r) => (
    <Badge className={r === "pass" ? "bg-green-100 text-green-700 border-green-200" : "bg-red-100 text-red-700 border-red-200"}>
      {tbResultLabel(r)}
    </Badge>
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between max-md:flex-col max-md:items-start max-md:gap-2">
            <CardTitle className="text-base">TB Test</CardTitle>
            <div className="flex gap-2 flex-wrap">
              {latest && (
                <Button size="sm" variant="outline" onClick={() => openEdit(latest)}>
                  <Pencil className="w-3.5 h-3.5 mr-1.5" />Edit
                </Button>
              )}
              {latest ? (
                <Button size="sm" variant="outline" onClick={() => openNew(true)}>
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" />Renew + Upload
                </Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => openNew(false)}>
                  <Plus className="w-3.5 h-3.5 mr-1.5" />Add
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {!latest ? (
            <p className="text-sm text-muted-foreground">No TB test on file. Add the date the TB test was read, the expiration date, the result and the scanned document.</p>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-3 flex-wrap text-sm">
                {resultBadge(latest.result)}
                {status && <span className={`inline-flex px-3 py-1 rounded-full font-medium border ${status.color}`}>{status.label}</span>}
                <span className="text-muted-foreground">Date TB test read: <span className="font-medium text-foreground">{fmt(latest.test_date)}</span></span>
                <span className="text-muted-foreground">Expires: <span className="font-medium text-foreground">{fmt(latest.expiration_date)}</span></span>
                {status && (
                  <span className="text-muted-foreground">
                    ({status.days >= 0 ? `${status.days} days remaining` : `${Math.abs(status.days)} days overdue`})
                  </span>
                )}
              </div>
              {latest.document_url ? (
                <div className="flex items-center gap-2 p-2 bg-muted/40 rounded-md">
                  <FileUp className="w-4 h-4 text-muted-foreground shrink-0" />
                  <span className="text-xs text-muted-foreground">TB test document on file</span>
                  <StorageLink value={latest.document_url} target="_blank" rel="noopener noreferrer"
                    className="ml-auto text-xs text-primary flex items-center gap-1 hover:underline">
                    View <ExternalLink className="w-3 h-3" />
                  </StorageLink>
                </div>
              ) : (
                <p className="text-xs text-amber-700">No scanned document uploaded. Use Edit to attach it, or Renew + Upload for the yearly test.</p>
              )}
              {sorted.length > 1 && (
                <div className="border-t pt-2 space-y-1">
                  <p className="text-xs text-muted-foreground">Earlier tests</p>
                  {sorted.slice(1).map((r) => (
                    <div key={r.id} className="flex items-center gap-3 text-xs text-muted-foreground">
                      {resultBadge(r.result)}
                      <span>Read {fmt(r.test_date)}</span>
                      <span>Expired {fmt(r.expiration_date)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{editingId ? "Edit TB Test" : renewing ? "Renew TB Test" : "Record TB Test"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Scanned TB test document{renewing ? " *" : ""}</Label>
              <Input type="file" accept=".pdf,.jpg,.jpeg,.png" className="mt-1"
                onChange={(e) => setForm((f) => ({ ...f, file: e.target.files?.[0] || null }))} />
              <ScanDocumentButton label="TB test" onFile={(file) => setForm((f) => ({ ...f, file }))} />
              {form.file && <p className="text-xs text-muted-foreground mt-1">{form.file.name}</p>}
            </div>
            <div>
              <Label>Date TB Test Read *</Label>
              <Input type="date" className="mt-1" value={form.test_date}
                onChange={(e) => setForm((f) => ({ ...f, test_date: e.target.value, expiration_date: f.expiration_date || tbOneYearLater(e.target.value) }))} />
            </div>
            <div>
              <Label>Expiration Date *</Label>
              <Input type="date" className="mt-1" value={form.expiration_date} onChange={(e) => setForm((f) => ({ ...f, expiration_date: e.target.value }))} />
            </div>
            <div>
              <Label>Result *</Label>
              <div className="flex gap-2 mt-1">
                {tbResultOptions().map(([v, l]) => (
                  <Button key={v} type="button" size="sm" variant={form.result === v ? "default" : "outline"}
                    onClick={() => setForm((f) => ({ ...f, result: v }))}>{l}</Button>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate()} disabled={!!tbFormError(form) || (renewing && !form.file) || saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
