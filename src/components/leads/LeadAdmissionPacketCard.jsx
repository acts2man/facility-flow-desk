// Admission packet (LIC 604 + forms) generated from the lead card, before move-in. The files are saved as lead
// documents and carry over to the resident at conversion. Server rules: supabase/functions/_shared/leadAdmissionPacket.ts.
import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { FileText, Loader2, AlertTriangle, CheckCircle2, XCircle, ExternalLink, Layers } from "lucide-react";
import StorageLink from "@/components/ui/StorageLink";
import PacketDownloadButtons from "@/components/documents/PacketDownloadButtons";
import GeneratedFormsOnFile, { generatedFormsKey } from "@/components/documents/GeneratedFormsOnFile";
import { useToast } from "@/components/ui/use-toast";
import { useActor } from "@/hooks/useActor";
import { useLeadDocuments } from "@/hooks/useLeadDocuments";
import { supabase } from "@/lib/supabaseClient";
import RateFormDialog from "@/components/documents/RateFormDialog";
import PacketDetailsDialog from "@/components/documents/PacketDetailsDialog";
import { needsPacketDetails, packetWarnings, roomChoice } from "@/lib/packetDetailsDialog";
import {
  PACKET_FORMS,
  ALL_PACKET_FORM_KEYS,
  PACKET_DOCUMENT_TYPES,
  orderedForms,
  variantLabel,
  previewLeadPacket,
  generateLeadPacket,
} from "@/lib/leadAdmissionPacket";

const FORM_LABEL = Object.fromEntries(PACKET_FORMS.map((f) => [f.key, f.label]));

export default function LeadAdmissionPacketCard({ leadId, lead }) {
  const { toast } = useToast();
  const { user } = useActor();
  const qc = useQueryClient();
  const { documents } = useLeadDocuments(leadId);

  const [checked, setChecked] = useState({ lic_604: true });
  const [generating, setGenerating] = useState(false);
  const [results, setResults] = useState(null);
  const [replaceState, setReplaceState] = useState(null);
  const [replaceReason, setReplaceReason] = useState("");
  const [pendingForms, setPendingForms] = useState([]);
  const [pendingRateForm, setPendingRateForm] = useState(null);
  const [pendingDetails, setPendingDetails] = useState(null);
  // Forms waiting on the packet details, then on the rate form dialog (set when the rate form is among them).
  const [detailsForms, setDetailsForms] = useState(null);
  const [rateDialogForms, setRateDialogForms] = useState(null);

  // The room held for this lead, if any, pre-picks the room type.
  const { data: leadRoomType } = useQuery({
    queryKey: ["lead-packet-room", lead?.target_room_id],
    enabled: !!detailsForms && !!lead?.target_room_id,
    queryFn: async () => {
      const { data, error } = await supabase.from("room").select("room_type").eq("id", lead.target_room_id).maybeSingle();
      if (error) throw error;
      return data?.room_type || null;
    },
  });

  // Re-ask when the fields the packet is built from change.
  const previewQ = useQuery({
    queryKey: [
      "lead-packet-preview", leadId, lead?.target_facility_id, lead?.payer_alias_id,
      lead?.secondary_payer_alias_id, lead?.payer_not_known, lead?.status, lead?.expected_move_in_date,
    ],
    queryFn: () => previewLeadPacket(leadId),
    enabled: !!leadId,
    retry: false,
  });
  const preview = previewQ.data;
  const blocker = preview?.blocker || null;

  const packetDocs = useMemo(
    () => (documents || []).filter((d) => PACKET_DOCUMENT_TYPES.includes(d.document_type)),
    [documents],
  );
  const selected = useMemo(() => orderedForms(Object.keys(checked).filter((k) => checked[k])), [checked]);

  async function run(forms, opts = {}) {
    if (!forms.length) return;
    // First the responsible party and the choices, then the rate form's answers. Each dialog calls run again.
    if (needsPacketDetails(forms) && opts.packet_details === undefined) {
      setDetailsForms(forms);
      return;
    }
    setPendingDetails(opts.packet_details || null);
    // The rate form needs its answers first: the dialog asks them, then calls run again with rate_form set
    // (an object, or null for "generate it blank").
    if (forms.includes("rate_disclosure") && opts.rate_form === undefined) {
      setRateDialogForms(forms);
      return;
    }
    setGenerating(true);
    setPendingForms(forms);
    setPendingRateForm(opts.rate_form || null);
    try {
      const data = await generateLeadPacket(leadId, forms, {
        ...opts,
        uploaded_by: user?.full_name || user?.email || undefined,
      });
      if (data?.requires_replace_confirmation) {
        setReplaceState({ existing_forms: data.existing_forms || [] });
        return;
      }
      setResults(data?.results || null);
      setReplaceState(null);
      setReplaceReason("");
      qc.invalidateQueries({ queryKey: generatedFormsKey("lead", leadId) });
      if (!data?.success) {
        toast({ variant: "destructive", title: "Generation failed", description: data?.error || "Unknown error" });
        return;
      }
      const n = (data.results || []).filter((r) => r.status === "generated").length;
      toast({
        title: n > 1 ? `${n} documents generated` : "Document generated",
        description: "Kept in this packet tool only, not added to the lead's documents.",
      });
    } catch (e) {
      toast({ variant: "destructive", title: "Generation failed", description: e.message });
    } finally {
      setGenerating(false);
    }
  }

  return (
    <Card className="md:col-span-2">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <FileText className="w-4 h-4 text-primary" />Admission packet (LIC 604 + forms)
          {packetDocs.length > 0 && <Badge variant="outline" className="text-xs ml-1">{packetDocs.length} on file</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Filled from the lead card: the home picked for this person, their date of birth, the expected move-in date as
          the admission date (left blank when the lead has none), and the lead's payers for Private Pay or Program-Funded. Saved here and copied to the
          resident when the lead is converted.
        </p>

        {previewQ.isLoading ? (
          <p className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> Checking the lead…</p>
        ) : previewQ.isError ? (
          <p className="text-xs text-red-600">Could not check this lead: {previewQ.error?.message}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {preview?.variant && <Badge className="bg-purple-100 text-purple-800">{variantLabel(preview.variant)}</Badge>}
            {preview?.variant_confidence === "low" && (
              <span className="text-amber-700 flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> Unconfirmed, please check</span>
            )}
            {preview?.variant_reason && <span className="text-muted-foreground">{preview.variant_reason}</span>}
          </div>
        )}

        {blocker && (
          <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" /> {blocker}
          </div>
        )}

        <div className="space-y-2">
          {PACKET_FORMS.map((f) => (
            <label key={f.key} className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={!!checked[f.key]} onCheckedChange={() => setChecked((c) => ({ ...c, [f.key]: !c[f.key] }))} />
              {f.label}
            </label>
          ))}
          <p className="text-[11px] text-muted-foreground">
            Picking the rate form opens a few questions (type, reason, rates, effective date) so it comes out filled in.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <Button size="sm" onClick={() => run(selected)} disabled={generating || !!blocker || !preview || selected.length === 0}>
            {generating ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Generating…</> : `Generate selected${selected.length ? ` (${selected.length})` : ""}`}
          </Button>
          <Button size="sm" variant="outline" onClick={() => run(ALL_PACKET_FORM_KEYS)} disabled={generating || !!blocker || !preview}>
            <Layers className="w-4 h-4 mr-2" /> Full admissions packet
          </Button>
        </div>

        {results && results.length > 0 && (
          <ul className="space-y-1 border-t pt-2">
            {results.map((r) => (
              <li key={r.form} className="flex items-center justify-between gap-3 text-sm">
                <span className="flex items-center gap-2">
                  {r.status === "generated" ? <CheckCircle2 className="w-4 h-4 text-green-600" /> : <XCircle className="w-4 h-4 text-red-500" />}
                  {FORM_LABEL[r.form] || r.form}
                  {r.status !== "generated" && r.error && <span className="text-[11px] text-red-600">{r.error}</span>}
                </span>
                {r.status === "generated" && r.file_url && (
                  <StorageLink value={r.file_url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary inline-flex items-center gap-1">
                    <ExternalLink className="w-3 h-3" /> Open
                  </StorageLink>
                )}
              </li>
            ))}
          </ul>
        )}
        {packetWarnings(results, FORM_LABEL).length > 0 && (
          <div className="mt-3 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2 space-y-1">
            {packetWarnings(results, FORM_LABEL).map((w) => <p key={w}>{w}</p>)}
          </div>
        )}
        {results && results.length > 0 && (
          <PacketDownloadButtons results={results} labels={FORM_LABEL} name={[lead?.first_name, lead?.last_name].filter(Boolean).join(" ")} source="lead" ownerId={lead?.id} />
        )}

        {lead?.id && <GeneratedFormsOnFile leadId={lead.id} labels={FORM_LABEL} name={[lead?.first_name, lead?.last_name].filter(Boolean).join(" ")} />}

        {packetDocs.length > 0 && (
          <div className="border-t pt-2 space-y-1">
            <p className="text-xs font-medium text-muted-foreground">On file for this lead</p>
            {packetDocs.map((d) => (
              <StorageLink key={d.id} value={d.file_url} target="_blank" rel="noopener noreferrer" className="text-xs text-foreground hover:text-primary hover:underline flex items-center gap-1">
                <ExternalLink className="w-3 h-3 shrink-0" /><span className="truncate">{d.document_name}</span>
              </StorageLink>
            ))}
          </div>
        )}
      </CardContent>

      <PacketDetailsDialog
        open={!!detailsForms}
        onOpenChange={(v) => { if (!v) setDetailsForms(null); }}
        forms={detailsForms}
        defaults={{ room_type: roomChoice(leadRoomType) }}
        busy={generating}
        onSubmit={(packet_details) => { const f = detailsForms; setDetailsForms(null); run(f, { packet_details }); }}
      />

      <RateFormDialog
        open={!!rateDialogForms}
        onOpenChange={(v) => { if (!v) setRateDialogForms(null); }}
        variant={preview?.variant}
        defaults={{
          type: "initial",
          effective_date: lead?.expected_move_in_date || "",
          original_admission_date: lead?.expected_move_in_date || "",
          responsible_party: pendingDetails?.responsible_party?.name || "",
        }}
        busy={generating}
        onSubmit={(rateForm) => { const f = rateDialogForms; setRateDialogForms(null); run(f, { packet_details: pendingDetails, rate_form: rateForm }); }}
        onSkip={() => { const f = rateDialogForms; setRateDialogForms(null); run(f, { packet_details: pendingDetails, rate_form: null }); }}
      />

      <Dialog open={!!replaceState} onOpenChange={(v) => { if (!v) { setReplaceState(null); setReplaceReason(""); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Replace existing document{(replaceState?.existing_forms?.length || 0) > 1 ? "s" : ""}?</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              This lead already has these forms. Generating keeps the old files and adds new ones. Enter a reason to go on.
            </p>
            <ul className="text-sm border rounded-md divide-y">
              {(replaceState?.existing_forms || []).map((ef) => (
                <li key={ef.form} className="px-3 py-2">{ef.label || FORM_LABEL[ef.form] || ef.form}</li>
              ))}
            </ul>
            <div>
              <Label className="text-xs">Reason (required)</Label>
              <Textarea value={replaceReason} onChange={(e) => setReplaceReason(e.target.value)} rows={3} className="mt-1" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setReplaceState(null); setReplaceReason(""); }}>Cancel</Button>
            <Button
              disabled={!replaceReason.trim() || generating}
              onClick={() => run(pendingForms, { replace_confirmed: true, replace_reason: replaceReason.trim(), rate_form: pendingRateForm, packet_details: pendingDetails })}
            >
              {generating ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Generating…</> : "Replace & generate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
