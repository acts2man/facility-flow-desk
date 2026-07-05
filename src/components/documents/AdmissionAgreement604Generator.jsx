// Admission Agreement (LIC 604) generator — Admission Packet Generator, piece 2.
//
// REPLACES the old localStorage/free-text AdmissionAgreementGenerator. This flow
// generates a REAL filled DOCX server-side (edge function
// `generate-admission-document`) from the versioned document_template, saves it
// to the resident-documents bucket, and records a resident_document row
// (document_type 'lic_604a') so it shows on the resident's Documents tab.
//
// Scope (piece 2): resident subject + LIC 604 only. The variant (Private Pay /
// Program-Funded) is DERIVED server-side from the resident's active billing
// profiles and shown read-only for the operator to confirm before generating.
// Lead / manual-entry subjects and the other four forms + full packet come in 2b.

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  FileText, Search, Loader2, UserCheck, AlertTriangle, X, CheckCircle2, ExternalLink,
} from "lucide-react";
import { useActor } from "@/hooks/useActor";
import { useToast } from "@/components/ui/use-toast";

const EDGE_FUNCTION = "generate-admission-document";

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
  const { user } = useActor();

  const [pickerQuery, setPickerQuery] = useState("");
  const [selected, setSelected] = useState(null);

  // Derived-variant preview (from a dry preview call on resident select).
  const [preview, setPreview] = useState(null); // { variant, variant_reason, variant_confidence }
  const [previewing, setPreviewing] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState(null); // { file_url, resident_document_id }

  // Replace-confirmation modal state.
  const [replaceState, setReplaceState] = useState(null); // { existing }
  const [replaceReason, setReplaceReason] = useState("");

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

  // Invoke the edge function. Returns the parsed JSON body (never throws on a
  // business error — the body carries { success:false, error }).
  async function invokeGenerate(body) {
    const { data, error } = await supabase.functions.invoke(EDGE_FUNCTION, { body });
    if (error) {
      // Try to surface the function's JSON error body if present.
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
    setResult(null);
    setPreview(null);
    setReplaceState(null);
    setReplaceReason("");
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
      // Non-fatal — the operator can still generate; variant will be shown then.
      setPreview(null);
    } finally {
      setPreviewing(false);
    }
  }

  async function runGenerate({ replace_confirmed = false, replace_reason = "" } = {}) {
    if (!selected?.id) return;
    setGenerating(true);
    try {
      const data = await invokeGenerate({
        resident_id: selected.id,
        forms: ["lic_604"],
        replace_confirmed,
        replace_reason,
        uploaded_by: user?.full_name || user?.email || undefined,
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
        setReplaceState({ existing: data.existing });
        return;
      }
      if (!data?.success) {
        toast({ variant: "destructive", title: "Generation failed", description: data?.error || "Unknown error" });
        return;
      }
      setReplaceState(null);
      setReplaceReason("");
      setResult({ file_url: data.file_url, resident_document_id: data.resident_document_id });
      toast({ title: "LIC 604 generated", description: "Saved to the resident's Documents tab." });
    } catch (e) {
      toast({ variant: "destructive", title: "Generation failed", description: e.message });
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="min-h-[calc(100vh-56px)] bg-gray-50">
      <div className="max-w-3xl mx-auto p-6">
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <Button variant="ghost" size="sm" onClick={onBack}>← Back</Button>
          <div className="p-2 rounded-lg bg-purple-100 text-purple-800"><FileText className="w-5 h-5" /></div>
          <div>
            <h1 className="text-xl font-bold text-gray-900">Admission Agreement (LIC 604)</h1>
            <p className="text-sm text-gray-600">Generate a filled LIC 604 from the current template and save it to the resident's documents.</p>
          </div>
        </div>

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
                <Button variant="ghost" size="sm" className="text-gray-500" onClick={() => { setSelected(null); setPreview(null); setResult(null); }}>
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

        {/* Generate */}
        {selected && !result && (
          <Button
            onClick={() => runGenerate()}
            disabled={generating}
            className="w-full bg-purple-600 hover:bg-purple-700"
          >
            {generating ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Generating…</> : "Generate 604"}
          </Button>
        )}

        {/* Success */}
        {result && (
          <Card className="border-green-200 bg-green-50">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 text-green-800 font-medium">
                <CheckCircle2 className="w-5 h-5" /> LIC 604 generated and saved
              </div>
              <p className="text-sm text-green-700 mt-1">It now appears on the resident's Documents tab (Form 604A badge).</p>
              <div className="flex items-center gap-3 mt-3">
                <a href={result.file_url} target="_blank" rel="noopener noreferrer">
                  <Button variant="outline" size="sm" className="text-green-700 border-green-300">
                    <ExternalLink className="w-4 h-4 mr-1" /> Open document
                  </Button>
                </a>
                <Button variant="ghost" size="sm" onClick={() => { setResult(null); }}>Generate again</Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Replace-confirmation modal */}
      <Dialog open={!!replaceState} onOpenChange={(v) => { if (!v) { setReplaceState(null); setReplaceReason(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Replace existing LIC 604?</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-gray-600">
              A current LIC 604 is already on file for <span className="font-medium">{selected?.name}</span>
              {replaceState?.existing?.document_name ? <> ({replaceState.existing.document_name})</> : null}. Generating a new one keeps the old file and adds the new one. Enter a reason to proceed.
            </p>
            {replaceState?.existing?.file_url && (
              <a href={replaceState.existing.file_url} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 inline-flex items-center gap-1">
                <ExternalLink className="w-3 h-3" /> View current document
              </a>
            )}
            <div>
              <Label className="text-xs text-gray-600">Reason for replacement (required)</Label>
              <Textarea
                value={replaceReason}
                onChange={(e) => setReplaceReason(e.target.value)}
                placeholder="e.g. Facility address corrected; regenerating with updated licensee info."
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
              onClick={() => runGenerate({ replace_confirmed: true, replace_reason: replaceReason.trim() })}
            >
              {generating ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Generating…</> : "Replace & Generate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
