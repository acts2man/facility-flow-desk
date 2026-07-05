import React, { useState, useEffect, useRef, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { Camera, FileImage, X, Loader2, CheckCircle2, AlertCircle, Plus, Trash2, Sparkles } from "lucide-react";
import { format } from "date-fns";

// Media types the analyze-receipt Edge Function (and Claude vision) accepts. A
// file outside this set skips analysis entirely and falls back to manual coding.
const AI_SUPPORTED_MEDIA = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

// Read a File's bytes as bare base64 (no data-URL prefix) for the analyze-receipt
// `receipt_base64` input. We analyze off the in-memory file the cardholder just
// picked — NOT a storage object — so no extra upload happens (the single real
// upload still occurs once, at submit).
const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const res = String(reader.result || "");
    const comma = res.indexOf(",");
    resolve(comma >= 0 ? res.slice(comma + 1) : res);
  };
  reader.onerror = () => reject(reader.error || new Error("Could not read file"));
  reader.readAsDataURL(file);
});

// Subtle pill marking a field the AI pre-filled and the user hasn't edited yet.
// Purely visual — it does not affect the submission payload. Editing the field
// clears it (the value is now human-entered).
function AiBadge() {
  return (
    <span
      title="AI-suggested — edit to override"
      className="inline-flex items-center gap-0.5 text-[10px] leading-none font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-full px-1.5 py-0.5"
    >
      <Sparkles className="w-2.5 h-2.5" /> AI-suggested
    </span>
  );
}

export default function ReceiptSubmission() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  // Split allocation: one or more rows of { facility_id, gl_code, amount }. The
  // cardholder is the only one who knows if a receipt covers more than one home,
  // so they can split it here (same LLC only — facilityOptions is LLC-scoped).
  // Lines must sum to the charge total. The accountant can still adjust on approval.
  const [splits, setSplits] = useState([{ facility_id: "", gl_code: "", amount: 0 }]);
  const [notes, setNotes] = useState("");
  // One receipt can have multiple attachments (e.g. a multi-page receipt, or a
  // photo + an itemized PDF). Each entry is { file, preview, key }.
  const [receipts, setReceipts] = useState([]);

  // ── AI receipt reading (analyze-receipt Edge Function) ────────────────────
  // Non-blocking, best-effort layer over the manual coding form. The manual
  // path stays 100% intact and is the fallback for every failure / low-confidence
  // case — nothing here can prevent or alter a submission.
  const [aiState, setAiState] = useState("idle"); // idle | reading | done | failed
  const [aiSuggestion, setAiSuggestion] = useState(null);
  // Per-line badge flags, kept index-parallel to `splits`. Each entry may hold
  // { facility_id?: true, gl_code?: true, amount?: true } for fields the AI filled.
  const [aiBadges, setAiBadges] = useState([{}]);
  // The primary attachment's key we've already analyzed (avoid re-analyzing the
  // same file); flips true once the cardholder edits ANY coding field so a late
  // suggestion never clobbers manual work.
  const lastAnalyzedKeyRef = useRef(null);
  const userTouchedRef = useRef(false);

  // Fetch receipt pending record by token
  const { data: receiptRecord, isLoading, error } = useQuery({
    queryKey: ["receipt-pending", token],
    queryFn: () => base44.entities.ReceiptPending.filter({ submission_token: token }).then(r => r[0]),
    enabled: !!token,
    retry: false,
  });

  // Fetch the linked bank transaction so the Charge Details card can show what
  // the charge actually was. ReceiptPending only carries amount/vendor/date —
  // the human-readable bank description and the card last-4 live on the
  // BankTransaction row. Pull them so the cardholder can tell WHICH purchase
  // this is. Only safe-to-expose fields are read out of the row below
  // (description, vendor_name, card_last_four); no full card number / no PII.
  const { data: bankTxn } = useQuery({
    queryKey: ["receipt-bank-txn", receiptRecord?.bank_transaction_id],
    queryFn: () => base44.entities.BankTransaction.filter({ id: receiptRecord.bank_transaction_id }).then(r => r[0] || null),
    enabled: !!receiptRecord?.bank_transaction_id,
    retry: false,
  });

  // Fetch facilities for the per-line home picker. Filtered to the CARD'S LLC:
  // receipt_pending carries llc_id (set when the card charge was imported), so a
  // public, unauthenticated page can still list exactly the homes that belong to
  // this card's LLC — and nothing from any other LLC. This mirrors the same-LLC
  // rule the accountant side enforces; here we simply never offer out-of-LLC homes.
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", receiptRecord?.llc_id],
    queryFn: () => receiptRecord ? base44.entities.Facility.filter({ llc_id: receiptRecord.llc_id }) : Promise.resolve([]),
    enabled: !!receiptRecord?.llc_id,
  });

  // Fetch COA codes. expense_category is GLOBAL (shared across all LLCs — no
  // llc_id column); load all active codes in account-number order.
  const { data: coaCodes = [] } = useQuery({
    queryKey: ["coa-codes", "all-active"],
    queryFn: () => base44.entities.ChartOfAccounts.filter({ active: true }, "code", 1000),
    enabled: !!receiptRecord,
  });

  const chargeTotal = receiptRecord ? Math.abs(Number(receiptRecord.amount) || 0) : 0;

  // Display-only derivations for the Charge Details card. The raw bank
  // description often has long runs of whitespace ("...WA S306006853150375
  // CARD 0317"); collapse multiple spaces to one for LEGIBILITY ONLY — the
  // stored value is never mutated. Vendor falls back from the receipt's
  // vendor_name (usually blank) to the bank row's vendor_name.
  const chargeDescription = (bankTxn?.description || "").replace(/\s+/g, " ").trim();
  const chargeVendor = receiptRecord?.vendor_name || bankTxn?.vendor_name || "";
  const cardLast4 = bankTxn?.card_last_four || receiptRecord?.card_last_four || "";

  // Homes the cardholder can assign each line to: every facility in the card's
  // LLC (the facilities query is already llc_id-scoped). A receipt can cover any
  // home in the LLC, so we don't narrow to a single assigned facility — the
  // caregiver picks the home each portion was for, which drives per-facility P&L.
  const facilityOptions = useMemo(
    () => [...facilities].sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [facilities],
  );

  // Seed the first line with the full charge once the record loads.
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current || !receiptRecord) return;
    setSplits([{ facility_id: receiptRecord.facility_id || "", gl_code: "", amount: chargeTotal }]);
    seededRef.current = true;
  }, [receiptRecord, chargeTotal]);

  // When only one facility is possible, fill it into any blank line.
  useEffect(() => {
    if (facilityOptions.length !== 1) return;
    const only = facilityOptions[0].id;
    setSplits(prev => prev.some(s => !s.facility_id)
      ? prev.map(s => (s.facility_id ? s : { ...s, facility_id: only }))
      : prev);
  }, [facilityOptions]);

  const totalAllocated = splits.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const remaining = Math.round((chargeTotal - totalAllocated) * 100) / 100;
  const balanced = Math.abs(remaining) <= 0.01;
  const allRowsValid = splits.every(r => r.facility_id && r.gl_code && Number(r.amount) > 0);

  const updateRow = (i, patch) => {
    userTouchedRef.current = true;
    setSplits(prev => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    // Any field the user just edited is no longer AI-suggested — drop its badge.
    setAiBadges(prev => {
      if (!prev[i] || !Object.keys(patch).some(k => prev[i][k])) return prev;
      const cleared = { ...prev[i] };
      for (const k of Object.keys(patch)) delete cleared[k];
      return prev.map((b, j) => (j === i ? cleared : b));
    });
  };
  const addRow = () => {
    userTouchedRef.current = true;
    setSplits(prev => [
      ...prev,
      {
        facility_id: facilityOptions.length === 1 ? facilityOptions[0].id : "",
        gl_code: "",
        amount: remaining > 0 ? remaining : 0,
      },
    ]);
    setAiBadges(prev => [...prev, {}]);
  };
  const removeRow = (i) => {
    userTouchedRef.current = true;
    setSplits(prev => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev));
    setAiBadges(prev => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev));
  };

  // Apply an analyze-receipt suggestion to the coding form. Only PREFILLS when
  // confident (high/medium) and the cardholder hasn't started coding — a bad
  // prefill people rubber-stamp is worse than none. Informational bits
  // (line_summary, amount_match) are surfaced separately regardless of this gate.
  const applySuggestion = (suggestion) => {
    if (userTouchedRef.current) return;
    if (suggestion.confidence === "low") return;
    const lines = Array.isArray(suggestion.suggested_lines) ? suggestion.suggested_lines : [];
    if (lines.length === 0) return;

    // Match suggested_facility_id to a REAL option; otherwise keep the existing
    // default (seeded facility / single-option) — never invent a facility.
    const facMatch = suggestion.suggested_facility_id
      && facilityOptions.some(f => f.id === suggestion.suggested_facility_id)
      ? suggestion.suggested_facility_id
      : null;
    const defaultFacility = facMatch
      || (facilityOptions.length === 1 ? facilityOptions[0].id : (receiptRecord.facility_id || ""));

    const newSplits = [];
    const newBadges = [];
    for (const ln of lines) {
      // Match gl_code to a real COA option; blank it if no match (never invent one).
      const glOpt = coaCodes.find(c => String(c.code) === String(ln.gl_code));
      const glMatch = glOpt ? glOpt.code : "";
      const amt = Number.isFinite(Number(ln.amount)) ? Math.round(Number(ln.amount) * 100) / 100 : 0;
      newSplits.push({ facility_id: defaultFacility, gl_code: glMatch, amount: amt });
      newBadges.push({
        ...(glMatch ? { gl_code: true } : {}),
        ...(amt > 0 ? { amount: true } : {}),
        ...(facMatch ? { facility_id: true } : {}),
      });
    }
    setSplits(newSplits);
    setAiBadges(newBadges);
  };

  // Kick off analysis for the primary attachment via the in-memory bytes.
  const runAnalysis = async (fileEntry) => {
    const mediaType = fileEntry.file?.type || "";
    if (!AI_SUPPORTED_MEDIA.includes(mediaType)) {
      setAiState("failed"); // unsupported type → silent manual fallback
      return;
    }
    setAiState("reading");
    setAiSuggestion(null);
    try {
      const base64 = await fileToBase64(fileEntry.file);
      const { data, error } = await supabase.functions.invoke("analyze-receipt", {
        body: { submission_token: token, receipt_base64: base64, media_type: mediaType },
      });
      if (error) throw error;
      if (data?.ok && data.suggestion) {
        setAiSuggestion(data.suggestion);
        setAiState("done");
        applySuggestion(data.suggestion);
      } else {
        setAiState("failed"); // analysis_failed → manual coding
      }
    } catch {
      // Network / timeout / non-2xx (invalid_token, file_too_large) → never block
      // the page; the manual flow works exactly as it does today.
      setAiState("failed");
    }
  };

  // Trigger analysis when the primary (first) attachment changes. Re-runs if the
  // first file is swapped; resets to idle when all attachments are removed.
  useEffect(() => {
    const primary = receipts[0];
    if (!primary) {
      if (aiState !== "idle") { setAiState("idle"); setAiSuggestion(null); }
      lastAnalyzedKeyRef.current = null;
      return;
    }
    if (!receiptRecord || lastAnalyzedKeyRef.current === primary.key) return;
    lastAnalyzedKeyRef.current = primary.key;
    runAnalysis(primary);
  }, [receipts, receiptRecord]);

  // Append every selected file (the inputs allow multiple). Repeated taps of
  // Take Photo / Upload keep adding to the list rather than replacing.
  const addReceipts = (files) => {
    if (!files || files.length === 0) return;
    const incoming = Array.from(files).map((file, i) => ({
      file,
      preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      key: `${Date.now()}-${i}-${file.name || "file"}`,
    }));
    setReceipts(prev => [...prev, ...incoming]);
  };
  const removeReceiptAt = (idx) => setReceipts(prev => {
    const target = prev[idx];
    if (target?.preview) URL.revokeObjectURL(target.preview);
    return prev.filter((_, j) => j !== idx);
  });

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (receipts.length === 0) throw new Error("At least one receipt is required");
      if (!allRowsValid) throw new Error("Each line needs a facility, a GL code, and an amount.");
      if (!balanced) throw new Error(`Line amounts must add up to the charge total of $${chargeTotal.toFixed(2)}.`);

      // Upload every attachment to Supabase storage. Path is unique per file
      // (timestamp + index). Collect all public URLs; the first is the primary.
      const ts = Date.now();
      const receiptUrls = [];
      for (let i = 0; i < receipts.length; i++) {
        const r = receipts[i];
        const ext = (r.file?.name || "file").split(".").pop();
        const path = `receipts/${receiptRecord.id}/${ts}-${i}.${ext}`;
        const { error: uploadError } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, r.file, { upsert: false });
        if (uploadError) throw new Error(uploadError.message);
        receiptUrls.push(supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl);
      }

      // The first line stays in the legacy gl_code_selected / facility_id fields
      // so existing review/list code keeps working. A true multi-line split is
      // additionally persisted in cardholder_splits (jsonb) — only written when
      // there is more than one line, so single-line submissions never depend on
      // the new column (see the SQL in the PR summary).
      const payload = {
        // receipt_url stays = the FIRST attachment for back-compat with the many
        // readers of the single field; receipt_urls (jsonb) holds the full set.
        receipt_url: receiptUrls[0],
        receipt_urls: receiptUrls,
        gl_code_selected: splits[0].gl_code,
        facility_id: splits[0].facility_id || receiptRecord.facility_id,
        notes_from_cardholder: notes || null,
        status: "submitted",
        submitted_at: new Date().toISOString(),
      };
      if (splits.length > 1) {
        payload.cardholder_splits = splits.map(s => ({
          facility_id: s.facility_id,
          gl_code: s.gl_code,
          amount: Math.round((Number(s.amount) || 0) * 100) / 100,
        }));
      }
      await base44.entities.ReceiptPending.update(receiptRecord.id, payload);

      return true;
    },
    onSuccess: () => {
      toast({ title: "Receipt submitted!", description: "Your receipt has been received and will be reviewed shortly." });
      setTimeout(() => navigate("/"), 2000);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  if (error || !receiptRecord) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="max-w-md w-full">
          <CardContent className="pt-6 text-center">
            <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-3" />
            <h3 className="font-semibold mb-2">Link Expired or Invalid</h3>
            <p className="text-muted-foreground text-sm mb-4">
              This receipt submission link is no longer valid. Please contact your accounting manager for a new link.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const isOverdue = new Date() > new Date(receiptRecord.due_date);

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-50 p-4 flex flex-col">
      <div className="flex-1 flex items-center justify-center">
        <Card className="max-w-lg w-full">
          <CardHeader className="bg-gradient-to-r from-blue-500 to-indigo-500 text-white rounded-t-lg">
            <CardTitle className="text-2xl">Submit Your Receipt</CardTitle>
          </CardHeader>

          <CardContent className="pt-6 space-y-6">
            {/* Charge Details */}
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <h4 className="font-semibold text-sm mb-3">Charge Details</h4>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Amount:</span>
                  <span className="font-semibold">${receiptRecord.amount.toFixed(2)}</span>
                </div>
                {chargeVendor && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Vendor:</span>
                    <span className="font-semibold">{chargeVendor}</span>
                  </div>
                )}
                {chargeDescription && (
                  <div className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">Charge:</span>
                    <span className="font-medium break-words leading-snug">{chargeDescription}</span>
                  </div>
                )}
                {cardLast4 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Card:</span>
                    <span className="font-semibold">Card ••••{cardLast4}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Date:</span>
                  <span className="font-semibold">{format(new Date(receiptRecord.transaction_date), "MMM d, yyyy")}</span>
                </div>
                {isOverdue && (
                  <div className="mt-3 p-2 bg-red-100 border border-red-300 rounded flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
                    <span className="text-xs text-red-700 font-semibold">Due: {format(new Date(receiptRecord.due_date), "PPp")}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Receipt Upload — one or more photos / PDFs */}
            <div>
              <Label className="mb-3 block">Receipt Photo(s)/Document(s) *</Label>
              <div className="space-y-3">
                {/* Thumbnails of everything attached so far */}
                {receipts.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    {receipts.map((r, i) => (
                      <div key={r.key} className="relative">
                        {r.preview ? (
                          <img src={r.preview} alt={r.file.name} className="w-full h-24 object-cover rounded-lg border" />
                        ) : (
                          <div className="w-full h-24 bg-muted rounded-lg border flex items-center justify-center">
                            <FileImage className="w-6 h-6 text-muted-foreground" />
                          </div>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          className="absolute top-1 right-1 h-6 w-6 bg-red-500 hover:bg-red-600 text-white rounded-full"
                          onClick={() => removeReceiptAt(i)}
                        >
                          <X className="w-3.5 h-3.5" />
                        </Button>
                        <p className="text-[10px] text-muted-foreground mt-1 truncate">{r.file.name}</p>
                      </div>
                    ))}
                  </div>
                )}

                {/* Add controls stay available so more can be attached */}
                <div className="space-y-2">
                  <Button
                    variant="outline"
                    className="w-full h-24 border-2 border-dashed flex flex-col items-center justify-center gap-2"
                    onClick={() => cameraInputRef.current?.click()}
                  >
                    <Camera className="w-6 h-6 text-primary" />
                    <span className="text-sm font-medium">{receipts.length > 0 ? "Take Another Photo" : "Take Photo"}</span>
                  </Button>
                  <Button
                    variant="outline"
                    className="w-full h-12"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <FileImage className="w-4 h-4 mr-2" />
                    {receipts.length > 0 ? "Add Image(s)/PDF(s)" : "Upload Image/PDF"}
                  </Button>
                </div>
              </div>
              <input ref={cameraInputRef} type="file" accept="image/*" capture onChange={e => { addReceipts(e.target.files); e.target.value = ""; }} className="hidden" />
              <input ref={fileInputRef} type="file" accept="image/*,.pdf" multiple onChange={e => { addReceipts(e.target.files); e.target.value = ""; }} className="hidden" />
            </div>

            {/* Coding — one line per home if the receipt covers more than one */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2">
                  <Label>{splits.length > 1 ? "Split Coding *" : "Coding *"}</Label>
                  {aiState === "reading" && (
                    <span className="inline-flex items-center gap-1 text-xs text-blue-600">
                      <Loader2 className="w-3 h-3 animate-spin" /> Reading receipt…
                    </span>
                  )}
                </div>
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={addRow}>
                  <Plus className="w-3 h-3" /> Add home/line
                </Button>
              </div>
              <p className="text-xs text-muted-foreground mb-3">
                If this receipt covers more than one home, add a line for each. Lines must add up to ${chargeTotal.toFixed(2)}.
              </p>

              {/* AI context: what the receipt looks like, and a soft manual-fallback note. */}
              {aiState === "done" && aiSuggestion?.line_summary && (
                <p className="text-xs text-blue-700 bg-blue-50 border border-blue-100 rounded px-2 py-1.5 mb-3 flex items-start gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  <span>Receipt appears to be: {aiSuggestion.line_summary}</span>
                </p>
              )}
              {aiState === "failed" && (
                <p className="text-xs text-muted-foreground mb-3">
                  Couldn't auto-read this receipt — please code it manually.
                </p>
              )}

              <div className="space-y-3">
                {splits.map((row, i) => (
                  <div key={i} className="border rounded-lg p-3 space-y-3 bg-muted/20">
                    {splits.length > 1 && (
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-muted-foreground">Line {i + 1}</span>
                        <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => removeRow(i)}>
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    )}

                    <div>
                      <Label className="text-xs flex items-center gap-1.5 flex-wrap">
                        Home / Facility *{aiBadges[i]?.facility_id && <AiBadge />}
                      </Label>
                      <Select value={row.facility_id} onValueChange={v => updateRow(i, { facility_id: v })}>
                        <SelectTrigger className="mt-1">
                          <SelectValue placeholder="Which home was this for?" />
                        </SelectTrigger>
                        <SelectContent>
                          {facilityOptions.map(f => (
                            <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs flex items-center gap-1.5 flex-wrap">
                          GL Code *{aiBadges[i]?.gl_code && <AiBadge />}
                        </Label>
                        <Select value={row.gl_code} onValueChange={v => updateRow(i, { gl_code: v })}>
                          <SelectTrigger className="mt-1">
                            <SelectValue placeholder="Select GL code..." />
                          </SelectTrigger>
                          <SelectContent>
                            {[...coaCodes].sort((a, b) => (a.code || 0) - (b.code || 0)).map(coa => (
                              <SelectItem key={coa.id} value={coa.code}>
                                {coa.code} — {coa.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <Label className="text-xs flex items-center gap-1.5 flex-wrap">
                          Amount *{aiBadges[i]?.amount && <AiBadge />}
                        </Label>
                        <Input
                          type="number"
                          step="any"
                          min="0"
                          inputMode="decimal"
                          placeholder="0.00"
                          className="mt-1"
                          value={row.amount === 0 ? "" : row.amount}
                          onChange={e => updateRow(i, { amount: e.target.value === "" ? 0 : parseFloat(e.target.value) || 0 })}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {splits.length > 1 && (
                <div className={`flex items-center justify-between p-2 mt-3 rounded-md text-xs font-medium ${balanced ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
                  <span className="flex items-center gap-1">
                    {balanced
                      ? <><CheckCircle2 className="w-3.5 h-3.5" />Lines balanced</>
                      : <><AlertCircle className="w-3.5 h-3.5" />Remaining: ${remaining.toFixed(2)}</>}
                  </span>
                  <span>Charge total: ${chargeTotal.toFixed(2)}</span>
                </div>
              )}

              {/* Amount-match guardrail — the core value. Non-blocking: warn only. */}
              {aiSuggestion?.amount_match === "mismatch" && (
                <div className="mt-3 p-2 bg-amber-50 border border-amber-300 rounded flex items-start gap-2 text-xs text-amber-800">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <span>
                    ⚠ Receipt total{aiSuggestion.receipt_total != null ? ` ($${Number(aiSuggestion.receipt_total).toFixed(2)})` : ""} doesn't
                    match the charge amount (${chargeTotal.toFixed(2)}). Double-check you uploaded the right receipt, or that the
                    full receipt is captured.
                  </span>
                </div>
              )}
              {aiSuggestion?.amount_match === "exact" && (
                <div className="mt-3 p-2 bg-emerald-50 border border-emerald-200 rounded flex items-center gap-2 text-xs text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> ✓ Receipt total matches the charge
                </div>
              )}
            </div>

            {/* Notes */}
            <div>
              <Label>Notes (optional)</Label>
              <Textarea
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="Who / what / why? For meals, list who it was for and the business reason."
                className="mt-2 h-20"
              />
            </div>

            {/* Submit Button */}
            <Button
              onClick={() => submitMutation.mutate()}
              disabled={receipts.length === 0 || !allRowsValid || !balanced || submitMutation.isPending}
              className="w-full h-12 text-base font-semibold bg-green-600 hover:bg-green-700"
            >
              {submitMutation.isPending ? (
                <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Submitting...</>
              ) : (
                <><CheckCircle2 className="w-4 h-4 mr-2" />Submit Receipt</>
              )}
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Footer */}
      <div className="text-center mt-4 text-xs text-muted-foreground">
        <p>Please submit your receipt within 24 hours of the charge.</p>
      </div>
    </div>
  );
}