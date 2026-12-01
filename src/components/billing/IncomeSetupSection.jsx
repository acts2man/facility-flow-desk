import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { DollarSign, CheckCircle2, Pencil, ChevronDown, ChevronUp, Upload, FileText } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { getSecondaryProfile, aliasForProfile, isCharity } from "@/lib/payerCanonical";
import { getIncomeState } from "@/lib/incomeState";
import StorageLink from "@/components/ui/StorageLink";

// Income-setup status ladder. "established" is the terminal/done state; the
// compliance checklist (computeIntakeChecklist) also treats submitted_to_payee
// and approved as done — except a submitted packet whose follow-up date passed.
const STATUS_OPTIONS = [
  { value: "not_started", label: "Not started" },
  { value: "packet_in_progress", label: "Packet in progress" },
  { value: "submitted_to_payee", label: "Submitted to payee" },
  { value: "approved", label: "Approved" },
  { value: "established", label: "Established" },
  { value: "declined_temp", label: "Declined (temporary)" },
];
const STATUS_LABELS = Object.fromEntries(STATUS_OPTIONS.map(o => [o.value, o.label]));

// The representative-payee / income-establishment services used in practice.
const PAYEE_OPTIONS = [
  { value: "ceps", label: "CEPS" },
  { value: "helping_hearts", label: "Helping Hearts" },
  { value: "other", label: "Other" },
];
const PAYEE_LABELS = Object.fromEntries(PAYEE_OPTIONS.map(o => [o.value, o.label]));

function todayStr() {
  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  return new Date().toISOString().split("T")[0];
}

function humanize(value, map) {
  if (!value) return null;
  return map[value] || value.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * IncomeSetupSection — Charity-secondary income establishment control.
 *
 * Self-gates to charity-secondary residents using the SAME canonical helpers
 * the intake engine uses (getSecondaryProfile + isCharity), so it renders for
 * exactly the residents whose compliance checklist shows the "Income setup"
 * item, and returns null for everyone else.
 *
 * Sets the fields the engine reads: income_setup_status, income_payee_service,
 * income_established_date, income_followup_date. The scanned packet is uploaded
 * as a normal resident_document (document_type "income_packet") via the shared
 * upload path, so it also appears on the Documents tab.
 *
 * Props: resident, profiles, payerAliases, onResidentUpdated.
 */
export default function IncomeSetupSection({ resident, profiles, payerAliases, onResidentUpdated }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [form, setForm] = useState({
    income_setup_status: resident?.income_setup_status || "not_started",
    income_payee_service: resident?.income_payee_service || "",
    income_established_date: resident?.income_established_date || "",
    income_followup_date: resident?.income_followup_date || "",
  });

  // Existing packet docs (shared cache key with DocumentsSection / Documents tab).
  const { data: docs = [] } = useQuery({
    queryKey: ["resident-docs", resident?.id],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: resident.id }),
    enabled: !!resident?.id,
  });

  // Applicability gate — mirror the engine's incomeApplicable:
  //   !!secondaryProfile && isCharity(secondaryAlias)
  const secondaryProfile = getSecondaryProfile(profiles, payerAliases);
  const secondaryAlias = aliasForProfile(secondaryProfile, payerAliases);
  if (!secondaryProfile || !isCharity(secondaryAlias)) return null;

  const status = resident?.income_setup_status || null;
  const isEstablished = status === "established";
  // Shared state — same helper the compliance checklist uses (badge can't drift).
  const incomeState = getIncomeState(resident);

  const latestPacket = [...docs]
    .filter(d => d.document_type === "income_packet")
    .sort((a, b) => new Date(b.uploaded_at || b.created_date || 0) - new Date(a.uploaded_at || a.created_date || 0))[0] || null;

  const openEdit = () => {
    setForm({
      income_setup_status: resident?.income_setup_status || "not_started",
      income_payee_service: resident?.income_payee_service || "",
      income_established_date: resident?.income_established_date || "",
      income_followup_date: resident?.income_followup_date || "",
    });
    setEditOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      // Default the established date to today when marking established without one.
      const establishedDate =
        form.income_setup_status === "established" && !form.income_established_date
          ? todayStr()
          : form.income_established_date || null;

      await base44.entities.Resident.update(resident.id, {
        income_setup_status: form.income_setup_status || null,
        income_payee_service: form.income_payee_service || null,
        income_established_date: establishedDate,
        income_followup_date: form.income_followup_date || null,
      });
      qc.invalidateQueries({ queryKey: ["residents"] });
      onResidentUpdated?.();
      setEditOpen(false);
      toast({ title: "Income setup updated" });
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  // Upload the scanned payee packet via the SAME path DocumentsSection uses, so
  // it lands as a normal resident_document and shows on the Documents tab.
  const handleUploadPacket = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      const up = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: resident.id });
      if (!up.success || !up.file_url) throw new Error(up.error || "Upload failed — no URL returned");
      await base44.entities.ResidentDocument.create({
        resident_id: resident.id,
        document_type: "income_packet",
        document_name: `Income Packet — ${file.name}`,
        file_url: up.file_url,
        uploaded_at: new Date().toISOString(),
      });
      qc.invalidateQueries({ queryKey: ["resident-docs", resident.id] });
      onResidentUpdated?.();
      toast({ title: "Income packet uploaded" });
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  const statusLabel = humanize(status, STATUS_LABELS) || "Not started";
  const payeeLabel = humanize(resident?.income_payee_service, PAYEE_LABELS);
  const establishedDate = resident?.income_established_date;
  const followupDate = resident?.income_followup_date;

  return (
    <Card className="border-blue-200 bg-blue-50/30">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <DollarSign className="w-4 h-4 text-blue-600" />
            <CardTitle className="text-sm font-semibold text-blue-900">Income Setup — Charity</CardTitle>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {/* Badge mirrors the compliance checklist via the shared
                getIncomeState helper: green/success when done, amber otherwise
                (overdue or in-progress). */}
            {incomeState.done ? (
              <Badge className="bg-emerald-100 text-emerald-700 border-emerald-300 border gap-1">
                <CheckCircle2 className="w-3 h-3" /> {incomeState.label}
              </Badge>
            ) : (
              <Badge className="bg-amber-100 text-amber-700 border-amber-300 border">
                {incomeState.label}
              </Badge>
            )}
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-blue-700 hover:text-blue-900" onClick={openEdit}>
              <Pencil className="w-3 h-3 mr-1" />Edit
            </Button>
          </div>
        </div>

        {isEstablished && (
          <div className="mt-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-3 py-2 flex items-center justify-between gap-2">
            <span>
              Income established
              {establishedDate ? <> on {format(parseISO(establishedDate), "MMM d, yyyy")}</> : null}
              {payeeLabel ? <> · payee: <span className="font-semibold">{payeeLabel}</span></> : null}
            </span>
            <button
              type="button"
              onClick={() => setShowDetail(s => !s)}
              className="text-emerald-700 hover:text-emerald-900 font-medium flex items-center gap-1 shrink-0"
            >
              {showDetail ? (<>Hide detail <ChevronUp className="w-3 h-3" /></>) : (<>Show detail <ChevronDown className="w-3 h-3" /></>)}
            </button>
          </div>
        )}
      </CardHeader>

      {/* Collapse the detail grid once established (read-only summary above). */}
      <CardContent className={`text-sm ${isEstablished && !showDetail ? "hidden" : ""}`}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <p className="text-xs text-muted-foreground">Status</p>
            <p className="font-medium">{statusLabel}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Payee Service</p>
            <p className="font-medium">{payeeLabel || "—"}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Follow-Up Date</p>
            <p className="font-medium">
              {followupDate ? format(parseISO(String(followupDate).slice(0, 10)), "MMM d, yyyy") : "—"}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Established Date</p>
            <p className="font-medium">
              {establishedDate ? format(parseISO(establishedDate), "MMM d, yyyy") : "—"}
            </p>
          </div>
        </div>

        {/* Payee packet upload — lands as a normal resident_document (income_packet). */}
        <div className="mt-3 pt-3 border-t border-blue-100 flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">Income Packet</p>
            {latestPacket ? (
              <StorageLink
                value={latestPacket.file_url}
                target="_blank"
                rel="noreferrer"
                className="text-sm font-medium text-primary hover:underline flex items-center gap-1 truncate"
              >
                <FileText className="w-3.5 h-3.5 shrink-0" />
                {latestPacket.document_name || "Income Packet"}
              </StorageLink>
            ) : (
              <p className="text-sm text-muted-foreground">No packet on file</p>
            )}
          </div>
          <label className="shrink-0">
            <input
              type="file"
              className="hidden"
              disabled={uploading}
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; handleUploadPacket(f); }}
            />
            <span className="inline-flex items-center gap-1.5 text-xs font-medium border rounded-md px-3 py-1.5 cursor-pointer hover:bg-muted">
              <Upload className="w-3.5 h-3.5" />
              {uploading ? "Uploading…" : latestPacket ? "Replace packet" : "Upload packet"}
            </span>
          </label>
        </div>

        <p className="text-xs text-muted-foreground mt-3">
          Charity residents bill at $0/mo until income is established. Mark "Established" once the
          representative payee / income source is confirmed, then convert the payer via Change Payer.
        </p>
      </CardContent>

      {/* Edit dialog */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Edit Income Setup</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Status</Label>
              <Select
                value={form.income_setup_status}
                onValueChange={v => setForm(f => ({ ...f, income_setup_status: v }))}
              >
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map(o => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Payee Service</Label>
              <Select
                value={form.income_payee_service}
                onValueChange={v => setForm(f => ({ ...f, income_payee_service: v }))}
              >
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select service..." /></SelectTrigger>
                <SelectContent>
                  {PAYEE_OPTIONS.map(o => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Follow-Up Date</Label>
              <Input
                type="date"
                className="mt-1"
                value={form.income_followup_date}
                onChange={e => setForm(f => ({ ...f, income_followup_date: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground mt-1">
                For "Submitted to payee": once this date passes, the checklist item reopens as
                "Follow-up overdue".
              </p>
            </div>
            <div>
              <Label>Established Date</Label>
              <Input
                type="date"
                className="mt-1"
                value={form.income_established_date}
                onChange={e => setForm(f => ({ ...f, income_established_date: e.target.value }))}
              />
              {form.income_setup_status === "established" && !form.income_established_date && (
                <p className="text-xs text-muted-foreground mt-1">Defaults to today if left blank.</p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
