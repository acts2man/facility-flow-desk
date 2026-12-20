// MasterCare ECM Referral generator — slice 1 (FILL + SAVE only).
//
// Rep picks a resident / unplaced lead -> we auto-fill the MasterCare ECM referral
// from assessment data (src/lib/mcReferralMapping.js) -> rep reviews and completes
// the gaps -> "Generate & Save" calls the fill-mc-ecm-referral Edge Function to
// produce the filled + flattened PDF, then durably saves it the SAME way the LIC
// 603 generator does (uploadFileToSupabase -> resident_document).
//
// NOT in this slice: AI condition suggestions, auto-emailing MasterCare, and
// lead -> resident document carryover. A pure pre-conversion lead therefore gets
// the PDF stored in the bucket + a local Documents record, but no resident_document
// row (that FK needs a real resident) — surfaced honestly in the toast.
//
// Structure mirrors PreplacementAppraisalGenerator: picker card -> prefill ->
// editable form for ALL fields with amber "needs review" flags -> facility address
// dropdown -> generate/save. The form is keyed directly by the mangled AcroForm
// field names so the reviewed values hand straight to the Edge Function.

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  HeartHandshake, Search, Loader2, UserCheck, AlertTriangle, X, CheckCircle2, ExternalLink, Lock,
} from "lucide-react";
import {
  buildMCReferralPrefill, buildMCReferralPayload,
  MC_FORM_SECTIONS, MC_TEXT_KEYS, MC_CHECK_KEYS, MC_TEXT, MC_STATIC,
} from "@/lib/mcReferralMapping";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { useActor } from "@/hooks/useActor";
import { useToast } from "@/components/ui/use-toast";
import StorageLink from "@/components/ui/StorageLink";

const EDGE_FUNCTION = "fill-mc-ecm-referral";
const STATIC_KEYS = new Set(Object.keys(MC_STATIC));
const OPTIONAL_KEYS = new Set(MC_FORM_SECTIONS.flatMap((s) => s.fields).filter((f) => f.optional).map((f) => f.key));
const isBlank = (v) => v === undefined || v === null || String(v).trim() === "";

// base64 -> File (the Edge Function returns the filled PDF as base64).
function base64ToFile(b64, filename) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], filename, { type: "application/pdf" });
}

// Facilities sorted like the directory: numeric home_number ascending, active first.
function sortFacilities(list) {
  return [...(list || [])].sort((a, b) => {
    const aActive = a.status === "active" ? 0 : 1;
    const bActive = b.status === "active" ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    const an = /^\d+$/.test(String(a.home_number)) ? parseInt(a.home_number, 10) : 9999;
    const bn = /^\d+$/.test(String(b.home_number)) ? parseInt(b.home_number, 10) : 9999;
    if (an !== bn) return an - bn;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
}

function ReviewChip() {
  return (
    <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-700 bg-amber-100 border border-amber-200 rounded-full px-1.5 py-0.5">
      <AlertTriangle className="w-3 h-3" />Needs review
    </span>
  );
}

function blankState() {
  const s = {};
  for (const k of MC_TEXT_KEYS) s[k] = "";
  for (const k of MC_CHECK_KEYS) s[k] = false;
  // Static defaults present even before a prefill runs.
  for (const [k, v] of Object.entries(MC_STATIC)) s[k] = v;
  return s;
}

export default function MasterCareECMReferralGenerator({ onBack, onSave, initialLeadId = null }) {
  const { user } = useActor();
  const { toast } = useToast();

  const [f, setF] = useState(blankState);
  const set = (key, val) => setF((p) => ({ ...p, [key]: val }));

  const [selected, setSelected] = useState(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [prefilling, setPrefilling] = useState(false);
  const [autofilled, setAutofilled] = useState(false);
  const [source, setSource] = useState(null);
  const [facilityChoice, setFacilityChoice] = useState("other"); // facility id, or "other"
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState(null); // { file_url, linked }

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "list-recent-mcref"],
    queryFn: () => base44.entities.Resident.list("-created_date", 500),
  });
  const { data: leads = [] } = useQuery({
    queryKey: ["leads", "unplaced-for-mcref"],
    queryFn: () => base44.entities.Lead.filter({ status: { $ne: "placed" } }, "-created_date", 500),
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", "list-for-mcref"],
    queryFn: () => base44.entities.Facility.list(),
  });
  const sortedFacilities = useMemo(() => sortFacilities(facilities), [facilities]);

  // Opened from a lead card: pick that lead and fill the form straight away (once its name has loaded).
  const autoPicked = React.useRef(false);
  React.useEffect(() => {
    if (!initialLeadId || autoPicked.current) return;
    const lead = (leads || []).find((x) => x.id === initialLeadId);
    if (!lead) return;
    autoPicked.current = true;
    handlePickResident({
      id: lead.id, kind: "Lead",
      name: [lead.first_name, lead.last_name].filter(Boolean).join(" ").trim() || "(unnamed)",
    });
  }, [initialLeadId, leads]);

  const pickList = useMemo(() => {
    const r = (residents || []).map((x) => ({
      id: x.id, name: [x.first_name, x.last_name].filter(Boolean).join(" ").trim() || "(unnamed)", kind: "Resident",
    }));
    const l = (leads || []).map((x) => ({
      id: x.id, name: [x.first_name, x.last_name].filter(Boolean).join(" ").trim() || "(unnamed)", kind: "Lead",
    }));
    const q = pickerQuery.trim().toLowerCase();
    return [...r, ...l].filter((x) => !q || x.name.toLowerCase().includes(q)).slice(0, 25);
  }, [residents, leads, pickerQuery]);

  // Amber "needs review": a non-static, non-optional TEXT field left empty after
  // an auto-fill. Checkboxes are never "gaps" (they're a definite yes/no the rep
  // confirms), and static/optional fields don't count.
  const reviewGaps = useMemo(() => {
    if (!autofilled) return [];
    return MC_FORM_SECTIONS.flatMap((s) => s.fields)
      .filter((fld) => fld.kind !== "checkbox" && !fld.static && !fld.optional && isBlank(f[fld.key]))
      .map((fld) => fld.label);
  }, [autofilled, f]);
  const isGap = (fld) => autofilled && fld.kind !== "checkbox" && !fld.static && !fld.optional && isBlank(f[fld.key]);

  async function handlePickResident(person) {
    setSelected(person);
    setPickerQuery("");
    setResult(null);
    setPrefilling(true);
    try {
      const { values, source: src } = await buildMCReferralPrefill(person.id);
      setF((prev) => ({ ...prev, ...values }));
      setSource(src);
      // Preselect the facility dropdown to the resident's assigned facility if we
      // resolved one (its address/phone already seeded the fields).
      setFacilityChoice(src?.defaultFacilityId || "other");
      setAutofilled(true);
      toast({ title: `Auto-filled from ${person.name}'s assessments`, description: "Review the flagged gaps, then generate & save." });
    } catch (err) {
      console.error("[MCReferral] prefill failed:", err);
      toast({ title: "Couldn't auto-fill", description: err?.message || String(err), variant: "destructive" });
    } finally {
      setPrefilling(false);
    }
  }

  // Facility dropdown drives BOTH member address and referrer phone (task rule).
  function handleFacilityChange(value) {
    setFacilityChoice(value);
    if (value === "other") return; // keep the current write-in address + phone
    const fac = sortedFacilities.find((x) => x.id === value);
    if (!fac) return;
    setF((prev) => ({
      ...prev,
      [MC_TEXT.MEMBER_ADDRESS]: fac.address || "",
      [MC_TEXT.REFERRER_PHONE]: fac.phone ? String(fac.phone) : "",
    }));
  }

  async function handleGenerateSave() {
    if (!selected?.id) {
      toast({ title: "Pick a resident or lead first", variant: "destructive" });
      return;
    }
    setGenerating(true);
    try {
      const payload = buildMCReferralPayload(f);
      const { data, error } = await supabase.functions.invoke(EDGE_FUNCTION, { body: payload });
      if (error) {
        let detail = error.message;
        try { const ctx = await error.context?.json?.(); if (ctx?.error) detail = ctx.error; } catch { /* ignore */ }
        throw new Error(detail || "Edge function call failed");
      }
      if (!data?.success) throw new Error(data?.error || "PDF fill failed");
      if (data?.missing_fields?.length) {
        console.warn("[MCReferral] template missing fields:", data.missing_fields);
        toast({
          title: "Some fields weren't on the template",
          description: `${data.missing_fields.length} field name(s) not found in the blank PDF — saved anyway. Check the console.`,
        });
      }

      const lastName = source?.lastName || f[MC_TEXT.MEMBER_NAME]?.trim().split(/\s+/).slice(-1)[0] || "Member";
      const firstName = source?.firstName || f[MC_TEXT.MEMBER_NAME]?.trim().split(/\s+/)[0] || "";
      // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
      const dateStr = new Date().toISOString().split("T")[0];
      const docName = `MasterCare ECM Referral — ${lastName}${firstName ? `, ${firstName}` : ""} — ${dateStr}`;
      const safe = docName.replace(/[^a-zA-Z0-9]+/g, "_");
      const file = base64ToFile(data.pdf_base64, `${safe}.pdf`);

      // A lead that has not become a resident keeps the form on the LEAD card (document type mc_referral, the one the
      // "Send to MasterCare" button reads). Anyone else is saved to the resident as before.
      const isLeadOnly = selected.kind === "Lead" && !source?.saveResidentId;
      const up = isLeadOnly
        ? await uploadFileToSupabase(file, "uploadLeadDocument", { lead_id: selected.id })
        : await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: selected.id });
      if (!up.success || !up.file_url) throw new Error(up.error || "Upload returned no URL");
      if (isLeadOnly) {
        await base44.entities.LeadDocument.create({
          lead_id: selected.id,
          document_type: "mc_referral",
          document_name: `${safe}.pdf`,
          file_url: up.file_url,
          storage_path: up.storage_path,
          uploaded_at: new Date().toISOString(),
          uploaded_by: user?.full_name || user?.email || null,
        });
      }

      // Durable resident_document row — only when we have a real resident id (the
      // FK needs one). A pure pre-conversion lead is stored in the bucket + local
      // record; linking to the resident is a later slice.
      const saveResidentId = source?.saveResidentId || null;
      let linked = false;
      if (saveResidentId) {
        await base44.entities.ResidentDocument.create({
          resident_id: saveResidentId,
          document_type: "MC_ECM_REFERRAL",
          document_name: docName,
          file_url: up.file_url,
          uploaded_at: new Date().toISOString(),
          ...(user?.full_name || user?.email ? { uploaded_by: user.full_name || user.email } : {}),
        });
        linked = true;
      }

      // Keep a local Documents-page record too (with the durable link).
      onSave?.({
        name: docName,
        type: "mc_ecm_referral",
        size: `${Math.ceil(file.size / 1024)} KB`,
        content: up.file_url,
        tags: ["mc_ecm_referral", "generated"],
        metadata: { resident_id: selected.id, save_resident_id: saveResidentId, file_url: up.file_url, subject_kind: selected.kind },
      });

      setResult({ file_url: up.file_url, linked: linked || isLeadOnly });
      toast({
        title: "MasterCare ECM Referral saved",
        description: isLeadOnly ? "Saved on the lead card as the referral document. Open the lead to preview and send it." : linked ? "Saved to the resident's Documents tab." : "Stored in resident-documents.",
      });
    } catch (err) {
      console.error("[MCReferral] generate/save failed:", err);
      toast({ title: "Couldn't generate & save", description: err?.message || String(err), variant: "destructive" });
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <div className="bg-gradient-to-r from-teal-600 to-emerald-700 text-white">
        <div className="max-w-7xl mx-auto px-6 py-5 flex items-center gap-3">
          <Button variant="ghost" size="sm" className="text-white hover:bg-white/10" onClick={onBack}>← Back</Button>
          <div className="p-2 rounded-lg bg-teal-500"><HeartHandshake className="w-5 h-5" /></div>
          <div>
            <h1 className="text-xl font-bold">MasterCare ECM Referral</h1>
            <p className="text-sm text-white/80">Auto-fill the ECM referral from assessment data, review the gaps, then generate &amp; save the PDF.</p>
          </div>
        </div>
      </div>

      <div className="max-w-4xl mx-auto p-6 space-y-6">
        {/* Picker */}
        <div className="bg-white rounded-xl border-2 border-teal-200 p-5">
          <h3 className="font-semibold text-teal-800 mb-1 flex items-center gap-2"><UserCheck className="w-4 h-4" />Auto-Fill from Assessment</h3>
          <p className="text-xs text-gray-500 mb-3">Pick a resident (or unplaced lead) to pull in what we already captured. Every field stays editable.</p>
          {selected ? (
            <div className="flex items-center justify-between gap-3 p-3 bg-teal-50 rounded-lg">
              <div className="flex items-center gap-2 text-sm">
                <UserCheck className="w-4 h-4 text-teal-600" />
                <span className="font-medium text-gray-800">{selected.name}</span>
                <span className={`text-xs px-1.5 py-0.5 rounded ${selected.kind === "Resident" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>{selected.kind}</span>
                {prefilling && <Loader2 className="w-4 h-4 animate-spin text-teal-500" />}
                {autofilled && !prefilling && <span className="text-xs text-emerald-600">auto-filled</span>}
              </div>
              <Button variant="ghost" size="sm" className="text-gray-500" onClick={() => { setSelected(null); setAutofilled(false); setSource(null); setResult(null); setFacilityChoice("other"); setF(blankState()); }}>
                <X className="w-4 h-4 mr-1" />Change
              </Button>
            </div>
          ) : (
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <Input placeholder="Search residents or leads by name…" value={pickerQuery} onChange={(e) => setPickerQuery(e.target.value)} className="pl-10" />
              {pickerQuery && (
                <div className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto bg-white border border-gray-200 rounded-lg shadow-lg">
                  {pickList.length === 0 ? (
                    <div className="px-3 py-2 text-sm text-gray-400">No matches</div>
                  ) : pickList.map((person) => (
                    <button key={`${person.kind}-${person.id}`} onClick={() => handlePickResident(person)}
                      className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-teal-50 text-sm">
                      <span className="text-gray-800">{person.name}</span>
                      <span className={`text-xs px-1.5 py-0.5 rounded ${person.kind === "Resident" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>{person.kind}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {source && !source.hasPre && !source.hasInPerson && (
            <p className="mt-2 text-xs text-amber-700 flex items-center gap-1"><AlertTriangle className="w-3 h-3" />No assessment on file for this person — most fields will need manual entry.</p>
          )}
        </div>

        {reviewGaps.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm font-medium text-amber-800 flex items-center gap-2"><AlertTriangle className="w-4 h-4" />Needs review — {reviewGaps.length} field{reviewGaps.length > 1 ? "s" : ""} still empty after auto-fill:</p>
            <p className="text-sm text-amber-700 mt-1">{reviewGaps.join(", ")}</p>
          </div>
        )}

        {/* Editable form */}
        {MC_FORM_SECTIONS.map((section) => (
          <Card key={section.title}>
            <CardContent className="p-5">
              <h3 className="font-semibold text-gray-800 mb-1">{section.title}</h3>
              {section.hint && <p className="text-xs text-gray-500 mb-3">{section.hint}</p>}
              <div className="space-y-3">
                {section.fields.map((fld) => {
                  if (fld.kind === "checkbox") {
                    return (
                      <label key={fld.key} className="flex items-start gap-3 p-2 rounded hover:bg-gray-50 cursor-pointer">
                        <Checkbox checked={!!f[fld.key]} onCheckedChange={(v) => set(fld.key, v === true)} className="mt-0.5" disabled={fld.static} />
                        <span className="text-sm text-gray-800">{fld.label}{fld.static && <span className="text-xs text-gray-400"> (fixed)</span>}</span>
                      </label>
                    );
                  }
                  if (fld.kind === "facility_address") {
                    return (
                      <div key={fld.key}>
                        <Label className="text-xs text-gray-600 flex items-center gap-2">{fld.label} {isGap(fld) && <ReviewChip />}</Label>
                        <select
                          value={facilityChoice}
                          onChange={(e) => handleFacilityChange(e.target.value)}
                          className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-md bg-white text-sm focus:outline-none focus:ring-1 focus:ring-teal-500"
                        >
                          <option value="other">Other (write-in)</option>
                          {sortedFacilities.map((fac) => (
                            <option key={fac.id} value={fac.id}>
                              {fac.name}{fac.address ? ` — ${fac.address}` : ""}
                            </option>
                          ))}
                        </select>
                        <Input
                          value={f[fld.key] || ""}
                          onChange={(e) => set(fld.key, e.target.value)}
                          placeholder="Member address"
                          className="mt-2 text-sm"
                        />
                        <p className="text-[11px] text-gray-400 mt-1">Selecting a facility fills this address and the referrer phone; “Other” lets you write in an address.</p>
                      </div>
                    );
                  }
                  if (fld.kind === "textarea") {
                    return (
                      <div key={fld.key}>
                        <Label className="text-xs text-gray-600 flex items-center gap-2">{fld.label} {isGap(fld) && <ReviewChip />}</Label>
                        <Textarea value={f[fld.key] || ""} onChange={(e) => set(fld.key, e.target.value)} rows={3} className="mt-1 text-sm" />
                      </div>
                    );
                  }
                  return (
                    <div key={fld.key}>
                      <Label className="text-xs text-gray-600 flex items-center gap-2">
                        {fld.label} {isGap(fld) && <ReviewChip />}
                      </Label>
                      <Input
                        value={f[fld.key] || ""}
                        onChange={(e) => set(fld.key, e.target.value)}
                        readOnly={STATIC_KEYS.has(fld.key)}
                        className={`mt-1 text-sm ${STATIC_KEYS.has(fld.key) ? "bg-gray-50 text-gray-500" : ""}`}
                      />
                      {fld.hint && <p className="text-[11px] text-gray-400 mt-1">{fld.hint}</p>}
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        ))}

        {/* Legal attestations — human only */}
        <div className="rounded-lg border border-gray-300 bg-gray-50 p-4">
          <p className="text-sm font-medium text-gray-700 flex items-center gap-2"><Lock className="w-4 h-4" />Consent &amp; attestation — completed by a human</p>
          <p className="text-sm text-gray-500 mt-1">The member-consent Yes/No and the “attesting the information is validated” box are legal attestations. They are never auto-filled and stay blank on the generated PDF for a person to complete on the interactive or printed form.</p>
        </div>

        {/* Generate / result */}
        {result ? (
          <Card className="border-emerald-200 bg-emerald-50">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 text-emerald-800 font-medium">
                <CheckCircle2 className="w-5 h-5" /> MasterCare ECM Referral generated and saved
              </div>
              <p className="text-sm text-emerald-700 mt-1">
                {result.linked ? "It now appears on the resident's Documents tab." : "Stored in resident-documents. It isn't linked to a resident yet (pre-conversion lead) — that carryover comes in a later slice."}
              </p>
              <div className="flex items-center gap-3 mt-3">
                <StorageLink value={result.file_url} target="_blank" rel="noopener noreferrer">
                  <Button variant="outline" size="sm" className="text-emerald-700 border-emerald-300"><ExternalLink className="w-4 h-4 mr-1" /> Open PDF</Button>
                </StorageLink>
                <Button variant="ghost" size="sm" onClick={() => setResult(null)}>Generate again</Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Button onClick={handleGenerateSave} disabled={!selected || generating} className="w-full bg-teal-600 hover:bg-teal-700">
            {generating ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Generating…</> : "Generate & Save"}
          </Button>
        )}
      </div>
    </div>
  );
}
