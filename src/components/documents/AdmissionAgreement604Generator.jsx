// Admission Packet Generator — piece 2b (all five forms + Full Admissions Packet).
//
// Generates REAL filled DOCX documents server-side (edge function
// `generate-admission-document`) from the versioned document_template rows, saves
// each to the resident-documents bucket, and records a resident_document row per
// form so they show on the resident's Documents tab with their correct badges.
//
// The variant (Private Pay / Program-Funded) is DERIVED server-side from the
// resident's active billing profiles and shown read-only for the operator to
// confirm. House Rules always uses the single shared template (variant handled
// server-side). Component/file name kept as-is so the /documents wiring is
// unchanged; it now covers the whole packet, not just the 604.

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  FileText, Search, Loader2, UserCheck, AlertTriangle, X, CheckCircle2, ExternalLink, Layers, XCircle,
} from "lucide-react";
import { useActor } from "@/hooks/useActor";
import { useToast } from "@/components/ui/use-toast";
import StorageLink from "@/components/ui/StorageLink";
import { rateOnFile } from "@/lib/rateOnFile";
import PacketDownloadButtons from "@/components/documents/PacketDownloadButtons";
import GeneratedFormsOnFile, { generatedFormsKey } from "@/components/documents/GeneratedFormsOnFile";
import { useQueryClient } from "@tanstack/react-query";
import RateFormDialog from "@/components/documents/RateFormDialog";
import PacketDetailsDialog from "@/components/documents/PacketDetailsDialog";
import { needsPacketDetails, packetWarnings, responsiblePartyFromResident, roomChoice } from "@/lib/packetDetailsDialog";
import LeadPacketPicker from "@/components/documents/LeadPacketPicker";

const EDGE_FUNCTION = "generate-admission-document";

// Canonical packet order: 604, Addendum, Fee Schedule, Rate Disclosure, House Rules.
const FORMS = [
  { key: "lic_604", label: "LIC 604 Admission Agreement" },
  { key: "admissions_addendum", label: "Admissions Agreement Addendum" },
  { key: "fee_schedule", label: "Optional Services & Fee Schedule" },
  { key: "rate_disclosure", label: "Rate Disclosure & Change Addendum" },
  { key: "house_rules", label: "House Rules" },
];
const ALL_FORM_KEYS = FORMS.map((f) => f.key);
const FORM_LABEL = Object.fromEntries(FORMS.map((f) => [f.key, f.label]));

function VariantBadge({ variant }) {
  if (!variant) return null;
  const isPrivate = variant === "private_pay";
  return (
    <Badge className={isPrivate ? "bg-emerald-100 text-emerald-800" : "bg-blue-100 text-blue-800"}>
      {isPrivate ? "Private Pay" : "Program-Funded"}
    </Badge>
  );
}

export default function AdmissionAgreement604Generator({ onBack }) {
  const { toast } = useToast();
  const qcGen = useQueryClient();
  const { user } = useActor();

  // "resident" (this generator, unchanged) or "lead" (an open lead's packet, owner 2026-12-15).
  const [subject, setSubject] = useState("resident");
  const [pickerQuery, setPickerQuery] = useState("");
  const [selected, setSelected] = useState(null);

  // Derived-variant preview (from a dry preview call on resident select).
  const [preview, setPreview] = useState(null); // { variant, variant_reason, variant_confidence }
  const [previewing, setPreviewing] = useState(false);

  // Which forms are checked (default: LIC 604 only).
  const [checked, setChecked] = useState({ lic_604: true });

  const [generating, setGenerating] = useState(false);
  const [results, setResults] = useState(null); // per-form results[]

  // Replace-confirmation modal state.
  const [replaceState, setReplaceState] = useState(null); // { existing_forms: [...] }
  const [replaceReason, setReplaceReason] = useState("");
  const [pendingForms, setPendingForms] = useState([]); // forms of the last generate attempt
  const [pendingRateForm, setPendingRateForm] = useState(null); // rate form answers of the last attempt
  const [rateDialogForms, setRateDialogForms] = useState(null); // forms waiting on the rate form dialog

  const [pendingDetails, setPendingDetails] = useState(null); // packet details of the last attempt
  const [detailsForms, setDetailsForms] = useState(null); // forms waiting on the packet details dialog

  const { data: residents = [], isLoading: loadingResidents } = useQuery({
    queryKey: ["residents", "list-recent-604"],
    queryFn: () => base44.entities.Resident.list("-created_date", 500),
  });

  const filtered = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    return (residents || [])
      .map((x) => ({
        id: x.id,
        name: [x.first_name, x.middle_name, x.last_name].filter(Boolean).join(" ").trim() || "(unnamed)",
        status: x.status,
      }))
      .filter((x) => !q || x.name.toLowerCase().includes(q))
      .slice(0, 25);
  }, [residents, pickerQuery]);

  // Rate form dialog defaults from the picked resident: move-in date as admission and effective date.
  const selectedResidentDefaults = useMemo(() => {
    const r = (residents || []).find((x) => x.id === selected?.id) || {};
    const moveIn = r.move_in_date ? String(r.move_in_date).slice(0, 10) : "";
    return { type: "initial", effective_date: moveIn, original_admission_date: moveIn, responsible_party: responsiblePartyFromResident(r, selected?.name || "")?.name || "" };
  }, [residents, selected]);

  // The room they live in now (current assignment, its bed, its room) pre-picks the room type.
  const { data: roomType } = useQuery({
    queryKey: ["packet-room-type", selected?.id],
    enabled: !!detailsForms && !!selected?.id,
    queryFn: async () => {
      const a = await supabase.from("assignment").select("bed_id").eq("resident_id", selected.id).eq("status", "active").not("bed_id", "is", null).limit(1).maybeSingle();
      if (a.error) throw a.error;
      if (!a.data?.bed_id) return null;
      const b = await supabase.from("bed").select("room_id").eq("id", a.data.bed_id).maybeSingle();
      if (b.error) throw b.error;
      if (!b.data?.room_id) return null;
      const r = await supabase.from("room").select("room_type").eq("id", b.data.room_id).maybeSingle();
      if (r.error) throw r.error;
      return r.data?.room_type || null;
    },
  });
  const packetDefaults = useMemo(() => ({
    responsible_party: responsiblePartyFromResident((residents || []).find((x) => x.id === selected?.id) || {}, selected?.name || ""),
    room_type: roomChoice(roomType),
  }), [residents, selected, roomType]);

  // Prefill for "Send for signature": the responsible party from the resident record (name + email when on file).
  const signDefaults = useMemo(() => {
    const rp = packetDefaults.responsible_party;
    return rp?.name ? { responsible_party: { name: rp.name, email: rp.email || "" } } : {};
  }, [packetDefaults]);

  // The resident's active billing profiles and payer names, read only while the rate form is open ("Use the rate on file").
  const { data: onFileData } = useQuery({
    queryKey: ["rate-on-file", selected?.id],
    enabled: !!rateDialogForms && !!selected?.id,
    queryFn: async () => {
      const { data: profiles, error } = await supabase
        .from("billing_profile")
        .select("id, status, is_soft_deleted, payer_alias_id, rate_amount, rate_type")
        .eq("resident_id", selected.id);
      if (error) throw error;
      const ids = [...new Set((profiles || []).map((p) => p.payer_alias_id).filter(Boolean))];
      let aliases = [];
      if (ids.length) {
        const r = await supabase.from("payer_alias").select("id, canonical, alias").in("id", ids);
        if (r.error) throw r.error;
        aliases = r.data || [];
      }
      return { profiles: profiles || [], aliases };
    },
  });
  const rateOnFileInfo = useMemo(
    () => (onFileData ? rateOnFile(onFileData.profiles, onFileData.aliases, preview?.variant) : null),
    [onFileData, preview?.variant],
  );

  const selectedFormKeys = useMemo(() => FORMS.filter((f) => checked[f.key]).map((f) => f.key), [checked]);

  // Invoke the edge function. Returns the parsed JSON body (never throws on a
  // business error — the body carries { success:false, error }).
  async function invokeGenerate(body) {
    const { data, error } = await supabase.functions.invoke(EDGE_FUNCTION, { body });
    if (error) {
      let detail = error.message;
      try {
        const ctx = await error.context?.json?.();
        if (ctx?.error) detail = ctx.error;
      } catch { /* ignore */ }
      throw new Error(detail || "Edge function call failed");
    }
    return data;
  }

  async function handlePickResident(person) {
    setSelected(person);
    setResults(null);
    setPreview(null);
    setReplaceState(null);
    setReplaceReason("");
    setChecked({ lic_604: true });
    // Lightweight preview: derive the variant WITHOUT generating (preview:true
    // makes the edge function return variant info and stop before any form work).
    setPreviewing(true);
    try {
      const data = await invokeGenerate({ resident_id: person.id, preview: true });
      setPreview({
        variant: data?.variant,
        variant_reason: data?.variant_reason,
        variant_confidence: data?.variant_confidence,
      });
    } catch (e) {
      setPreview(null);
    } finally {
      setPreviewing(false);
    }
  }

  async function runGenerate(formsList, { replace_confirmed = false, replace_reason = "", rate_form, packet_details } = {}) {
    if (!selected?.id || !formsList?.length) return;
    // Responsible party and the choices first (PacketDetailsDialog), then the rate form's answers.
    if (needsPacketDetails(formsList) && packet_details === undefined) {
      setDetailsForms(formsList);
      return;
    }
    setPendingDetails(packet_details || null);
    // The rate form asks its answers first (RateFormDialog); null there means "generate it blank".
    if (formsList.includes("rate_disclosure") && rate_form === undefined) {
      setRateDialogForms(formsList);
      return;
    }
    setGenerating(true);
    setPendingForms(formsList);
    setPendingRateForm(rate_form || null);
    try {
      const data = await invokeGenerate({
        resident_id: selected.id,
        forms: formsList,
        replace_confirmed,
        replace_reason,
        uploaded_by: user?.full_name || user?.email || undefined,
        ...(rate_form ? { rate_form } : {}),
        ...(packet_details ? { packet_details } : {}),
      });

      // Keep the variant badge fresh from the real response.
      if (data?.variant) {
        setPreview({
          variant: data.variant,
          variant_reason: data.variant_reason,
          variant_confidence: data.variant_confidence,
        });
      }

      if (data?.requires_replace_confirmation) {
        setReplaceState({ existing_forms: data.existing_forms || [] });
        return;
      }

      // Show whatever the function returned per-form (covers partial success).
      setResults(data?.results || null);
      setReplaceState(null);
      setReplaceReason("");

      if (!data?.success) {
        toast({ variant: "destructive", title: "Generation failed", description: data?.error || "Unknown error" });
        return;
      }
      const genCount = (data.results || []).filter((r) => r.status === "generated").length;
      toast({ title: genCount > 1 ? `${genCount} documents generated` : "Document generated", description: "Kept in the Document Generator (not added to the resident's Documents)." });
      qcGen.invalidateQueries({ queryKey: generatedFormsKey("resident", selected.id) });
    } catch (e) {
      toast({ variant: "destructive", title: "Generation failed", description: e.message });
    } finally {
      setGenerating(false);
    }
  }

  const toggleForm = (key) => setChecked((c) => ({ ...c, [key]: !c[key] }));

  return (
    <div className="min-h-[calc(100vh-56px)] bg-gray-50">
      <div className="max-w-3xl mx-auto p-6">
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <Button variant="ghost" size="sm" onClick={onBack}>← Back</Button>
          <div className="p-2 rounded-lg bg-purple-100 text-purple-800"><FileText className="w-5 h-5" /></div>
          <div>
            <h1 className="text-xl font-bold text-gray-900">Admission Packet (LIC 604 + forms)</h1>
            <p className="text-sm text-gray-600">Generate filled admission documents from the current templates and save them to the resident's or lead's documents.</p>
          </div>
        </div>

        <div className="mb-4 inline-flex rounded-lg border bg-white p-1" role="tablist" aria-label="Packet for">
          {[["resident", "For a resident"], ["lead", "For a lead"]].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={subject === key}
              onClick={() => setSubject(key)}
              className={`px-3 py-1.5 text-sm rounded-md ${subject === key ? "bg-purple-100 text-purple-800 font-medium" : "text-gray-600"}`}
            >
              {label}
            </button>
          ))}
        </div>

        {subject === "lead" ? <LeadPacketPicker /> : (<>

        {/* Resident picker */}
        <Card className="mb-4">
          <CardContent className="p-4">
            {!selected ? (
              <div>
                <Label className="text-xs text-gray-600">Select Resident</Label>
                <div className="relative mt-1">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <Input
                    placeholder="Search residents by name…"
                    value={pickerQuery}
                    onChange={(e) => setPickerQuery(e.target.value)}
                    className="pl-10"
                  />
                </div>
                <div className="mt-2 max-h-64 overflow-auto border rounded-lg divide-y">
                  {loadingResidents ? (
                    <div className="p-3 text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading residents…</div>
                  ) : filtered.length === 0 ? (
                    <div className="p-3 text-sm text-gray-500">No residents match.</div>
                  ) : filtered.map((person) => (
                    <button
                      key={person.id}
                      onClick={() => handlePickResident(person)}
                      className="w-full flex items-center justify-between px-3 py-2 hover:bg-gray-50 text-left"
                    >
                      <span className="text-sm text-gray-900">{person.name}</span>
                      {person.status ? <span className="text-[11px] text-gray-400">{person.status}</span> : null}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-full bg-green-100 text-green-700"><UserCheck className="w-4 h-4" /></div>
                  <div>
                    <div className="font-medium text-gray-900">{selected.name}</div>
                    <div className="flex items-center gap-2 mt-1">
                      {previewing ? (
                        <span className="text-xs text-gray-500 flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> Deriving variant…</span>
                      ) : (
                        <>
                          <VariantBadge variant={preview?.variant} />
                          {preview?.variant_confidence === "low" && (
                            <span className="text-[11px] text-amber-700 flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3" /> Unconfirmed — please verify
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <Button variant="ghost" size="sm" className="text-gray-500" onClick={() => { setSelected(null); setPreview(null); setResults(null); }}>
                  <X className="w-4 h-4" /> Change
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Variant reason */}
        {selected && preview?.variant_reason && (
          <div className="mb-4 text-xs text-gray-600 bg-white border rounded-lg p-3">
            <span className="font-medium text-gray-700">Variant basis:</span> {preview.variant_reason}
          </div>
        )}

        {/* Form selection + actions */}
        {selected && (
          <Card className="mb-4">
            <CardContent className="p-4 space-y-4">
              <div>
                <Label className="text-xs text-gray-600">Forms to generate</Label>
                <div className="mt-2 space-y-2">
                  {FORMS.map((f) => (
                    <label key={f.key} className="flex items-center gap-2 text-sm text-gray-800 cursor-pointer">
                      <Checkbox checked={!!checked[f.key]} onCheckedChange={() => toggleForm(f.key)} />
                      {f.label}
                      {f.key === "house_rules" && <span className="text-[11px] text-gray-400">(shared template)</span>}
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <Button
                  onClick={() => runGenerate(selectedFormKeys)}
                  disabled={generating || selectedFormKeys.length === 0}
                  className="bg-purple-600 hover:bg-purple-700"
                >
                  {generating ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Generating…</> : `Generate Selected${selectedFormKeys.length ? ` (${selectedFormKeys.length})` : ""}`}
                </Button>
                <Button
                  onClick={() => runGenerate(ALL_FORM_KEYS)}
                  disabled={generating}
                  variant="outline"
                  className="border-purple-300 text-purple-700"
                >
                  <Layers className="w-4 h-4 mr-2" /> Full Admissions Packet
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Per-form results */}
        {results && results.length > 0 && (
          <Card className="border-gray-200">
            <CardContent className="p-4">
              <div className="font-medium text-gray-900 mb-2">Results</div>
              <ul className="space-y-2">
                {results.map((r) => (
                  <li key={r.form} className="flex items-center justify-between gap-3 text-sm">
                    <span className="flex items-center gap-2">
                      {r.status === "generated" ? (
                        <CheckCircle2 className="w-4 h-4 text-green-600" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-500" />
                      )}
                      <span className="text-gray-800">{FORM_LABEL[r.form] || r.form}</span>
                      {r.status !== "generated" && r.error && (
                        <span className="text-[11px] text-red-600">— {r.error}</span>
                      )}
                    </span>
                    {r.status === "generated" && r.file_url && (
                      <StorageLink value={r.file_url} target="_blank" rel="noopener noreferrer" className="text-xs text-purple-700 inline-flex items-center gap-1 shrink-0">
                        <ExternalLink className="w-3 h-3" /> Open
                      </StorageLink>
                    )}
                  </li>
                ))}
              </ul>
              {packetWarnings(results, FORM_LABEL).length > 0 && (
                <div className="mt-3 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2 space-y-1">
                  {packetWarnings(results, FORM_LABEL).map((w) => <p key={w}>{w}</p>)}
                </div>
              )}
              <div className="mt-3"><PacketDownloadButtons results={results} labels={FORM_LABEL} name={selected?.name} source="resident" signDefaults={signDefaults} ownerId={selected?.id} /></div>
              <p className="text-xs text-gray-500 mt-3">Generated forms are kept here only, not on the resident's Documents tab. Signed copies go to Documents.</p>
            </CardContent>
          </Card>
        )}
        {selected?.id && <GeneratedFormsOnFile residentId={selected.id} labels={FORM_LABEL} name={selected?.name} signDefaults={signDefaults} />}
        </>)}
      </div>

      <PacketDetailsDialog
        open={!!detailsForms}
        onOpenChange={(v) => { if (!v) setDetailsForms(null); }}
        forms={detailsForms}
        defaults={packetDefaults}
        busy={generating}
        onSubmit={(details) => { const f = detailsForms; setDetailsForms(null); runGenerate(f, { packet_details: details }); }}
      />

      {/* Packet-aware replace-confirmation modal */}
      <RateFormDialog
        open={!!rateDialogForms}
        onOpenChange={(v) => { if (!v) setRateDialogForms(null); }}
        variant={preview?.variant}
        defaults={pendingDetails ? { ...selectedResidentDefaults, responsible_party: pendingDetails.responsible_party?.name || "" } : selectedResidentDefaults}
        rateOnFile={rateOnFileInfo}
        busy={generating}
        onSubmit={(rateForm) => { const f = rateDialogForms; setRateDialogForms(null); runGenerate(f, { packet_details: pendingDetails, rate_form: rateForm }); }}
        onSkip={() => { const f = rateDialogForms; setRateDialogForms(null); runGenerate(f, { packet_details: pendingDetails, rate_form: null }); }}
      />

      <Dialog open={!!replaceState} onOpenChange={(v) => { if (!v) { setReplaceState(null); setReplaceReason(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Replace existing document{(replaceState?.existing_forms?.length || 0) > 1 ? "s" : ""}?</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-gray-600">
              The following {(replaceState?.existing_forms?.length || 0) > 1 ? "forms already have" : "form already has"} a current version on file for <span className="font-medium">{selected?.name}</span>. Generating keeps the old file(s) and adds the new one(s). Enter a reason to proceed — all requested forms will be generated.
            </p>
            <ul className="text-sm text-gray-800 border rounded-lg divide-y">
              {(replaceState?.existing_forms || []).map((ef) => (
                <li key={ef.form} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span>{ef.label || FORM_LABEL[ef.form] || ef.form}</span>
                  {ef.file_url && (
                    <StorageLink value={ef.file_url} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 inline-flex items-center gap-1 shrink-0">
                      <ExternalLink className="w-3 h-3" /> Current
                    </StorageLink>
                  )}
                </li>
              ))}
            </ul>
            <div>
              <Label className="text-xs text-gray-600">Reason for replacement (required)</Label>
              <Textarea
                value={replaceReason}
                onChange={(e) => setReplaceReason(e.target.value)}
                placeholder="e.g. Facility address corrected; regenerating the packet with updated info."
                rows={3}
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setReplaceState(null); setReplaceReason(""); }}>Cancel</Button>
            <Button
              className="bg-purple-600 hover:bg-purple-700"
              disabled={!replaceReason.trim() || generating}
              onClick={() => runGenerate(pendingForms, { replace_confirmed: true, replace_reason: replaceReason.trim(), rate_form: pendingRateForm, packet_details: pendingDetails })}
            >
              {generating ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Generating…</> : "Replace & Generate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
