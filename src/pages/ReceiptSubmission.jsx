import { filterAll } from "@/lib/paginatedFetch";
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
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@/components/ui/command";
import { useToast } from "@/components/ui/use-toast";
import { Camera, FileImage, X, Loader2, CheckCircle2, AlertCircle, Plus, Trash2, Sparkles, UserPlus, User, Check, ChevronsUpDown, HandCoins } from "lucide-react";
import { format } from "date-fns";
import { byResidentName } from "@/lib/codingSort";
import { pickableFacilities } from "@/lib/facilityPicker";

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

// ── Resident attribution (Dimension 2) — HUMAN-driven only ────────────────────
// The AI never infers WHO an item was for; only the administrator knows. When a
// portion of a receipt is charged back to a resident, its coding line's GL code
// becomes 960 (Reimbursable – Resident) so 960 + resident_id is queryable later
// for back-billing. "We're covering it" keeps the AI's normal expense category.
const REIMBURSABLE_GL = "960";
const REIMBURSABLE_GL_NAME = "Reimbursable – Resident";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const residentName = (r) => `${r?.first_name || ""} ${r?.last_name || ""}`.trim() || "Resident";

// Searchable resident picker (shadcn Popover + Command combobox). Residents are
// already scoped to the card's LLC facilities by the caller.
function ResidentCombobox({ residents, value, onChange }) {
  const [open, setOpen] = useState(false);
  const selected = residents.find((r) => r.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between font-normal"
        >
          <span className={selected ? "" : "text-muted-foreground"}>
            {selected ? residentName(selected) : "Search resident…"}
          </span>
          <ChevronsUpDown className="w-4 h-4 opacity-50 flex-shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[var(--radix-popover-trigger-width)]" align="start">
        <Command>
          <CommandInput placeholder="Search resident…" />
          <CommandList>
            <CommandEmpty>No resident found.</CommandEmpty>
            <CommandGroup>
              {residents.map((r) => (
                <CommandItem
                  key={r.id}
                  value={`${residentName(r)} ${r.id}`}
                  onSelect={() => { onChange(r.id); setOpen(false); }}
                >
                  <Check className={`w-4 h-4 mr-2 ${r.id === value ? "opacity-100" : "opacity-0"}`} />
                  {residentName(r)}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// Dialog for attributing part (or all) of a coded line to a specific resident,
// then deciding charge-back vs. absorb. On confirm it calls onAttribute with the
// resident, the source line, the portion amount, and the mode ("charge"|"cover").
function ResidentAttributionDialog({ open, onClose, residents, sourceLines, glNameByCode, onAttribute }) {
  const [residentId, setResidentId] = useState("");
  const [sourceUid, setSourceUid] = useState("");
  const [amount, setAmount] = useState("");

  // Reset every time the dialog opens; default the source to the only eligible
  // line and pre-fill its full amount.
  useEffect(() => {
    if (!open) return;
    setResidentId("");
    const only = sourceLines.length === 1 ? sourceLines[0] : null;
    setSourceUid(only ? only._uid : "");
    setAmount(only ? String(only.amount) : "");
  }, [open, sourceLines]);

  const source = sourceLines.find((s) => s._uid === sourceUid);
  const maxAmount = source ? round2(source.amount) : 0;
  const portion = round2(amount);
  const amountValid = portion > 0 && portion <= maxAmount + 0.005;
  const resident = residents.find((r) => r.id === residentId);
  const canConfirm = !!residentId && !!source && amountValid;

  const confirm = (mode) => {
    if (!canConfirm) return;
    onAttribute({ residentId, sourceUid, amount: portion, mode });
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Is any of this for a specific resident?</DialogTitle>
          <DialogDescription>
            Pick the resident and the portion of the receipt that was for them. You'll then choose
            whether we charge them back or cover it — no accounting code needed.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div>
            <Label className="text-xs mb-1.5 block">Resident</Label>
            <ResidentCombobox residents={residents} value={residentId} onChange={setResidentId} />
          </div>

          <div>
            <Label className="text-xs mb-1.5 block">Which coded item is this for?</Label>
            <Select value={sourceUid} onValueChange={(v) => {
              setSourceUid(v);
              const s = sourceLines.find((x) => x._uid === v);
              setAmount(s ? String(s.amount) : "");
            }}>
              <SelectTrigger><SelectValue placeholder="Select a coded line…" /></SelectTrigger>
              <SelectContent>
                {sourceLines.map((s) => (
                  <SelectItem key={s._uid} value={s._uid}>
                    {(glNameByCode[s.gl_code] ? `${s.gl_code} — ${glNameByCode[s.gl_code]}` : s.gl_code)} · ${round2(s.amount).toFixed(2)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="text-xs mb-1.5 block">
              Amount for this resident {source ? <span className="text-muted-foreground">(max ${maxAmount.toFixed(2)})</span> : null}
            </Label>
            <Input
              type="number"
              step="any"
              min="0"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            {amount !== "" && !amountValid && (
              <p className="text-[11px] text-red-600 mt-1">Enter an amount between $0.01 and ${maxAmount.toFixed(2)}.</p>
            )}
          </div>
        </div>

        <DialogFooter className="flex-col sm:flex-col gap-2">
          <p className="text-xs text-muted-foreground w-full text-center">
            {resident ? `Are we charging ${residentName(resident)} back for this, or covering it?` : "Choose a resident and amount to continue."}
          </p>
          <div className="grid grid-cols-2 gap-2 w-full">
            <Button type="button" variant="outline" onClick={() => confirm("cover")} disabled={!canConfirm}>
              We're covering it
            </Button>
            <Button type="button" onClick={() => confirm("charge")} disabled={!canConfirm} className="bg-amber-600 hover:bg-amber-700">
              <HandCoins className="w-4 h-4 mr-1.5" /> Charge resident back
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function ReceiptSubmission() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  // Split allocation: one or more coding lines. Each line is
  //   { _uid, facility_id, gl_code, amount, resident_id, reimbursable, _source_uid, _orig_gl }
  // The first three + resident_id + reimbursable are the persisted shape (see the
  // submit payload); the _-prefixed fields are UI-only (line identity + source
  // tracking for return-on-remove) and are stripped before persistence.
  //   • Dimension 1 (category): facility_id + gl_code + amount — AI-prefilled, editable.
  //   • Dimension 2 (resident): resident_id + reimbursable — HUMAN-only, via the
  //     attribution dialog. reimbursable=true forces gl_code 960; covered keeps
  //     the AI's category.
  // Lines must sum to the charge total. The accountant can still adjust on approval.
  const uidRef = useRef(0);
  const mkLine = (partial = {}) => ({
    _uid: `L${++uidRef.current}`,
    facility_id: "",
    gl_code: "",
    amount: 0,
    resident_id: null,
    reimbursable: false,
    _source_uid: null,
    ...partial,
  });
  const [splits, setSplits] = useState(() => [{
    _uid: "L0", facility_id: "", gl_code: "", amount: 0, resident_id: null, reimbursable: false, _source_uid: null,
  }]);
  const [notes, setNotes] = useState("");
  // Resident-attribution dialog visibility.
  const [attributeOpen, setAttributeOpen] = useState(false);
  // One receipt can have multiple attachments (e.g. a multi-page receipt, or a
  // photo + an itemized PDF). Each entry is { file, preview, key }.
  const [receipts, setReceipts] = useState([]);

  // ── AI receipt reading (analyze-receipt Edge Function) ────────────────────
  // Non-blocking, best-effort layer over the manual coding form. The manual
  // path stays 100% intact and is the fallback for every failure / low-confidence
  // case — nothing here can prevent or alter a submission.
  const [aiState, setAiState] = useState("idle"); // idle | reading | done | failed
  const [aiSuggestion, setAiSuggestion] = useState(null);
  // Per-line badge flags, keyed by line `_uid` (survives line insert/remove/split
  // without index bookkeeping). Each entry may hold
  // { facility_id?: true, gl_code?: true, amount?: true } for fields the AI filled.
  const [aiBadges, setAiBadges] = useState({});
  // The primary attachment's key we've already analyzed (avoid re-analyzing the
  // same file); flips true once the cardholder edits ANY coding field so a late
  // suggestion never clobbers manual work.
  const lastAnalyzedKeyRef = useRef(null);
  const userTouchedRef = useRef(false);

  // Fetch receipt pending record by token
  const { data: receiptRecord, isLoading, error } = useQuery({
    queryKey: ["receipt-pending", token],
    // Read through the token-keyed function, never the table (receipt_pending is
    // finance-only; the link itself is the permission, so it can be forwarded).
    queryFn: async () => {
      const { data, error: rpcError } = await supabase.rpc("receipt_submission_get", { p_token: token });
      if (rpcError) throw rpcError;
      return data || null;
    },
    enabled: !!token,
    retry: false,
  });

  // Fetch the linked bank transaction so the Charge Details card can show what
  // the charge actually was. ReceiptPending only carries amount/vendor/date —
  // the human-readable bank description and the card last-4 live on the
  // BankTransaction row. Pull them so the cardholder can tell WHICH purchase
  // this is. Only safe-to-expose fields are read out of the row below
  // (description, vendor_name, card_last_four); no full card number / no PII.
  // The charge description / card last-4 now arrive with the token lookup (bank_transaction is
  // finance-only, so a non-finance submitter could not read it directly).
  const bankTxn = receiptRecord
    ? { description: receiptRecord.bank_description, vendor_name: receiptRecord.bank_vendor_name, card_last_four: receiptRecord.card_last_four }
    : null;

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
    queryFn: () => filterAll("ChartOfAccounts", { active: true }, "code"),
    enabled: !!receiptRecord,
  });

  const chargeTotal = receiptRecord ? Math.abs(Number(receiptRecord.amount) || 0) : 0;

  // Map gl_code → category name for line labels (960 gets a hardcoded fallback so
  // the label reads correctly even before the COA list resolves).
  const glNameByCode = useMemo(() => {
    const m = Object.fromEntries(coaCodes.map(c => [String(c.code), c.name]));
    if (!m[REIMBURSABLE_GL]) m[REIMBURSABLE_GL] = REIMBURSABLE_GL_NAME;
    return m;
  }, [coaCodes]);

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
    () => [...pickableFacilities(facilities)].sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [facilities],
  );

  // Residents for the attribution picker. Scoped to residents actively placed in
  // the card's LLC facilities (assigned_facility_id ∈ the LLC's facility ids) —
  // the same active-assignment scoping the billing split picker uses. This keeps
  // the list relevant and never exposes residents outside this card's LLC.
  const facilityIdList = useMemo(() => facilityOptions.map(f => f.id), [facilityOptions]);
  const { data: residentsRaw = [] } = useQuery({
    queryKey: ["receipt-residents", receiptRecord?.llc_id, facilityIdList],
    queryFn: () => facilityIdList.length
      ? filterAll("Resident", { assigned_facility_id: { $in: facilityIdList } }, "last_name")
      : Promise.resolve([]),
    enabled: !!receiptRecord && facilityIdList.length > 0,
  });
  const residents = useMemo(
    () => [...residentsRaw].filter(r => (r.status || "active") === "active").sort(byResidentName),
    [residentsRaw],
  );

  // Seed the first line with the full charge once the record loads.
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current || !receiptRecord) return;
    setSplits([mkLine({ facility_id: receiptRecord.facility_id || "", amount: chargeTotal })]);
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

  const updateLine = (uid, patch) => {
    userTouchedRef.current = true;
    setSplits(prev => prev.map(r => (r._uid === uid ? { ...r, ...patch } : r)));
    // Any field the user just edited is no longer AI-suggested — drop its badge.
    setAiBadges(prev => {
      const cur = prev[uid];
      if (!cur || !Object.keys(patch).some(k => cur[k])) return prev;
      const cleared = { ...cur };
      for (const k of Object.keys(patch)) delete cleared[k];
      return { ...prev, [uid]: cleared };
    });
  };
  const addRow = () => {
    userTouchedRef.current = true;
    setSplits(prev => [
      ...prev,
      mkLine({
        facility_id: facilityOptions.length === 1 ? facilityOptions[0].id : "",
        amount: remaining > 0 ? remaining : 0,
      }),
    ]);
  };
  // Remove a line. A resident line returns its amount to its source (partial) or
  // reverts in place to its original category line (full-line attribution); a
  // plain category line is just dropped (never below one total line).
  const removeLine = (uid) => {
    userTouchedRef.current = true;
    setSplits(prev => {
      const line = prev.find(s => s._uid === uid);
      if (!line) return prev;
      if (line.resident_id) {
        if (line._source_uid) {
          // Partial split: return the portion to the source line, drop this line.
          return prev
            .map(s => (s._uid === line._source_uid ? { ...s, amount: round2((Number(s.amount) || 0) + (Number(line.amount) || 0)) } : s))
            .filter(s => s._uid !== uid);
        }
        // Full-line attribution: revert this same line back to a category line.
        return prev.map(s => (s._uid === uid
          ? { ...s, resident_id: null, reimbursable: false, gl_code: s._orig_gl ?? "", _orig_gl: undefined }
          : s));
      }
      if (prev.length <= 1) return prev; // keep at least one category line
      return prev.filter(s => s._uid !== uid);
    });
    setAiBadges(prev => { if (!prev[uid]) return prev; const n = { ...prev }; delete n[uid]; return n; });
  };

  // Attribute a portion of a coded line to a resident, then set charge-back/absorb.
  //   • charge back → gl_code 960 (Reimbursable – Resident), reimbursable = true
  //   • cover       → keep the source line's AI category,      reimbursable = false
  // The administrator NEVER picks an accounting code — it's derived here.
  const attributeToResident = ({ residentId, sourceUid, amount, mode }) => {
    userTouchedRef.current = true;
    const covered = mode === "cover";
    setSplits(prev => {
      const src = prev.find(s => s._uid === sourceUid);
      if (!src) return prev;
      const portion = Math.min(round2(amount), round2(src.amount));
      if (!(portion > 0)) return prev;
      const targetGl = covered ? src.gl_code : REIMBURSABLE_GL;
      const full = Math.abs(portion - round2(src.amount)) < 0.005;
      if (full) {
        // Whole line is for this resident: convert it in place (remember its
        // original category so removal can revert cleanly).
        return prev.map(s => (s._uid === sourceUid
          ? { ...s, resident_id: residentId, reimbursable: !covered, gl_code: targetGl, _orig_gl: s._orig_gl ?? s.gl_code }
          : s));
      }
      // Partial: reduce the source and append a resident-tagged line.
      const reduced = prev.map(s => (s._uid === sourceUid ? { ...s, amount: round2(s.amount - portion) } : s));
      return [...reduced, mkLine({
        facility_id: src.facility_id,
        gl_code: targetGl,
        amount: portion,
        resident_id: residentId,
        reimbursable: !covered,
        _source_uid: sourceUid,
      })];
    });
  };

  // Coded lines eligible as an attribution source: category (non-resident) lines
  // with a facility, a GL code, and a positive amount.
  const sourceLines = useMemo(
    () => splits.filter(s => !s.resident_id && s.facility_id && s.gl_code && Number(s.amount) > 0),
    [splits],
  );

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
    const newBadges = {};
    for (const ln of lines) {
      // Match gl_code to a real COA option; blank it if no match (never invent one).
      const glOpt = coaCodes.find(c => String(c.code) === String(ln.gl_code));
      const glMatch = glOpt ? glOpt.code : "";
      const amt = Number.isFinite(Number(ln.amount)) ? round2(ln.amount) : 0;
      const line = mkLine({ facility_id: defaultFacility, gl_code: glMatch, amount: amt });
      newSplits.push(line);
      const badge = {
        ...(glMatch ? { gl_code: true } : {}),
        ...(amt > 0 ? { amount: true } : {}),
        ...(facMatch ? { facility_id: true } : {}),
      };
      if (Object.keys(badge).length) newBadges[line._uid] = badge;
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
      // so existing review/list code keeps working. The full set of coding lines
      // is persisted in cardholder_splits (jsonb) whenever there is more than one
      // line OR any line carries resident attribution — so a resident-tagged
      // single-line receipt still records resident_id / reimbursable (the legacy
      // scalar fields can't). UI-only line fields (_uid, _source_uid, _orig_gl)
      // are stripped; only the durable shape is written.
      const hasAttribution = splits.some(s => s.resident_id || s.reimbursable);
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
      if (splits.length > 1 || hasAttribution) {
        payload.cardholder_splits = splits.map(s => ({
          facility_id: s.facility_id,
          gl_code: s.gl_code,
          amount: round2(s.amount),
          // Dimension 2 — structured, back-billing-queryable. Backward compatible:
          // older rows without these keys read as resident_id=null / reimbursable=false.
          resident_id: s.resident_id || null,
          reimbursable: !!s.reimbursable,
        }));
      }
      const { error: submitError } = await supabase.rpc("receipt_submission_submit", {
        p_token: token,
        p_receipt_url: payload.receipt_url,
        p_receipt_urls: payload.receipt_urls,
        p_gl_code: payload.gl_code_selected,
        p_facility_id: payload.facility_id || null,
        p_notes: payload.notes_from_cardholder,
        p_splits: payload.cardholder_splits || null,
      });
      if (submitError) throw new Error(submitError.message);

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
                {splits.map((row) => (
                  row.resident_id ? (
                    // ── Resident-attributed line (Dimension 2) — human-driven. The
                    //    accounting code is derived (960 charge-back / AI category
                    //    when covered); the administrator only sets the amount. ──
                    <div key={row._uid} className={`border rounded-lg p-3 space-y-2 ${row.reimbursable ? "border-amber-300 bg-amber-50/60" : "border-emerald-200 bg-emerald-50/50"}`}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge variant="outline" className="gap-1 bg-white/70 text-xs">
                            <User className="w-3 h-3" />
                            {residentName(residents.find(r => r.id === row.resident_id)) }
                          </Badge>
                          {row.reimbursable ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                              <HandCoins className="w-3 h-3" /> Charge back · {REIMBURSABLE_GL} {REIMBURSABLE_GL_NAME}
                            </span>
                          ) : (
                            <span className="text-[11px] font-medium text-emerald-800">
                              We're covering · {row.gl_code ? `${row.gl_code} ${glNameByCode[row.gl_code] || ""}`.trim() : "category"}
                            </span>
                          )}
                        </div>
                        <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-destructive flex-shrink-0" onClick={() => removeLine(row._uid)}>
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                      <div className="flex items-end gap-2">
                        <div className="w-32">
                          <Label className="text-xs">Amount *</Label>
                          <Input
                            type="number"
                            step="any"
                            min="0"
                            inputMode="decimal"
                            placeholder="0.00"
                            className="mt-1"
                            value={row.amount === 0 ? "" : row.amount}
                            onChange={e => updateLine(row._uid, { amount: e.target.value === "" ? 0 : parseFloat(e.target.value) || 0 })}
                          />
                        </div>
                        <p className="text-[11px] text-muted-foreground pb-2">
                          {facilityOptions.find(f => f.id === row.facility_id)?.name || ""}
                        </p>
                      </div>
                    </div>
                  ) : (
                    // ── Category line (Dimension 1) — AI-prefilled, editable. ──
                    <div key={row._uid} className="border rounded-lg p-3 space-y-3 bg-muted/20">
                      {splits.length > 1 && (
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-muted-foreground">Item</span>
                          <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => removeLine(row._uid)}>
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      )}

                      <div>
                        <Label className="text-xs flex items-center gap-1.5 flex-wrap">
                          Home / Facility *{aiBadges[row._uid]?.facility_id && <AiBadge />}
                        </Label>
                        <Select value={row.facility_id} onValueChange={v => updateLine(row._uid, { facility_id: v })}>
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
                            GL Code *{aiBadges[row._uid]?.gl_code && <AiBadge />}
                          </Label>
                          <Select value={row.gl_code} onValueChange={v => updateLine(row._uid, { gl_code: v })}>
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
                            Amount *{aiBadges[row._uid]?.amount && <AiBadge />}
                          </Label>
                          <Input
                            type="number"
                            step="any"
                            min="0"
                            inputMode="decimal"
                            placeholder="0.00"
                            className="mt-1"
                            value={row.amount === 0 ? "" : row.amount}
                            onChange={e => updateLine(row._uid, { amount: e.target.value === "" ? 0 : parseFloat(e.target.value) || 0 })}
                          />
                        </div>
                      </div>
                    </div>
                  )
                ))}
              </div>

              {/* Dimension 2 trigger — resident attribution is HUMAN-only. Shown
                  once there's a coded line to draw from. Never auto-inferred. */}
              {sourceLines.length > 0 && residents.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-3 w-full h-9 text-xs gap-1.5 border-dashed"
                  onClick={() => setAttributeOpen(true)}
                >
                  <UserPlus className="w-3.5 h-3.5" /> Is any of this for a specific resident?
                </Button>
              )}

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

      <ResidentAttributionDialog
        open={attributeOpen}
        onClose={() => setAttributeOpen(false)}
        residents={residents}
        sourceLines={sourceLines}
        glNameByCode={glNameByCode}
        onAttribute={attributeToResident}
      />
    </div>
  );
}