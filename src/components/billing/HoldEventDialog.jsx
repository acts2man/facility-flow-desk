import { isHoldNotesEdit } from "@/lib/holdNotesEdit";
import React, { useState, useEffect, useMemo } from "react";
import DischargeOverrideDialog from "./DischargeOverrideDialog";
import { useAuth } from "@/lib/AuthContext";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { Badge } from "@/components/ui/badge";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import {
  HOLD_REASONS,
  computeHoldBillingImpact,
  computeDaysOut,
  requiresDischargeUpload,
  isMasterCareRecuperative,
  validateHoldDates,
  buildHoldDateAuditEntries,
  isHoldFieldCorrection,
} from "@/lib/holdLogic";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";

export default function HoldEventDialog({
  open,
  onOpenChange,
  mode, // "place" | "update" | "return"
  resident,
  activeHoldEvent,
  billingProfiles = [],
  // Optional. Only the Administrator Overseer's page passes it (she cannot read payer_alias); staff pass nothing and the
  // dialog reads payer_alias exactly as before.
  payerAliases: payerAliasesProp,
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();

  const [saving, setSaving] = useState(false);
  const [overrideDialogOpen, setOverrideDialogOpen] = useState(false);
  const [awolConfirmOpen, setAwolConfirmOpen] = useState(false);
  const [pendingAwolSave, setPendingAwolSave] = useState(false);

  // Roles allowed to perform discharge override
  const canOverride = ["home_admin", "home_director", "executive_director", "compliance_manager", "accounting_manager", "app_manager"].includes(functionalRole)
    || user?.role === "admin";

  const [holdReason, setHoldReason] = useState("emergency_room");
  const [holdNotes, setHoldNotes] = useState("");
  const [holdStart, setHoldStart] = useState("");
  const [statusChangeTime, setStatusChangeTime] = useState("");
  const [returnDate, setReturnDate] = useState("");
  const [returnNotes, setReturnNotes] = useState("");
  const [dischargeUrls, setDischargeUrls] = useState([]);
  const dischargeUrl = dischargeUrls[0] || ""; // first file; kept in discharge_document_url for older screens
  const [uploading, setUploading] = useState(false);
  const [alreadyReturned, setAlreadyReturned] = useState(false);

  // UPDATE mode only — corrected hold_start / hold_end for an EXISTING hold.
  // Held separately from the place-mode holdStart so the two paths never share
  // state: how new holds are created is unchanged.
  const [editHoldStart, setEditHoldStart] = useState("");
  const [editHoldEnd, setEditHoldEnd] = useState("");

  const { data: fetchedPayerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
    enabled: !payerAliasesProp,
  });
  const payerAliases = payerAliasesProp || fetchedPayerAliases;

  const activeBillingProfile =
    billingProfiles.find((p) => p.status === "active" && p.is_primary) ||
    billingProfiles.find((p) => p.status === "active");

  const resolvedAlias = useMemo(() => {
    if (!payerAliases.length) return null;
    const payerType = activeBillingProfile?.payer_type;
    if (payerType) {
      const byType = payerAliases.find(a => a.canonical === payerType.toLowerCase());
      if (byType) return byType;
    }
    const aliasId = activeBillingProfile?.payer_alias_id;
    if (aliasId) {
      const byId = payerAliases.find(a => a.id === aliasId);
      if (byId) return byId;
    }
    return null;
  }, [activeBillingProfile, payerAliases]);

  const payerCanonical = resolvedAlias?.canonical || "";
  const pauseLogicType = resolvedAlias?.pause_logic_type || "";

  // MasterCare Recuperative: the discharge document is OPTIONAL on return.
  // Scope key — treat a hold as MC Recuperative when the hold event's canonical
  // payer is "mastercare_recuperative" (fallback: the known MC Recuperative alias id),
  // and — for the "place + already returned" path where no hold event exists yet —
  // when the resolved active-profile payer is MC Recuperative.
  const MC_RECUPERATIVE_ALIAS_ID = "4ed10c09-bb96-4097-a3a7-c1602e15a875";
  const isMcRecuperativeHold =
    isMasterCareRecuperative(payerCanonical, pauseLogicType) ||
    (activeHoldEvent?.payer_alias_canonical || "").toLowerCase() === "mastercare_recuperative" ||
    activeHoldEvent?.payer_alias_id === MC_RECUPERATIVE_ALIAS_ID;

  // requiresDischargeUpload() only ever returned true for MC Recuperative, so excluding
  // MC Recuperative here makes the discharge document optional for that payer while leaving
  // MasterCare Long Term and every other payer exactly as they were.
  const needsDischarge = requiresDischargeUpload(payerCanonical, pauseLogicType) && !isMcRecuperativeHold;

  const daysOut = mode === "place"
    ? 0
    : activeHoldEvent?.hold_start
    ? computeDaysOut(activeHoldEvent.hold_start)
    : 0;

  const impact = computeHoldBillingImpact({
    payerCanonical,
    pauseLogicType,
    holdStart: activeHoldEvent?.hold_start || new Date().toISOString(),
    holdEnd: null,
    daysOut,
    holdReason: mode === "place" ? holdReason : activeHoldEvent?.hold_reason,
  });

  function toLocalDateTimeInput(date) {
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  useEffect(() => {
    if (open) {
      if (mode === "place") {
        setHoldStart(toLocalDateTimeInput(new Date()));
        setHoldReason("emergency_room");
        setHoldNotes("");
        setAlreadyReturned(false);
        setReturnDate(toLocalDateTimeInput(new Date()));
        setReturnNotes("");
        setDischargeUrls([]);
      } else if (mode === "update" && activeHoldEvent) {
        setHoldReason(activeHoldEvent.hold_reason || "emergency_room");
        setHoldNotes(activeHoldEvent.notes || "");
        setStatusChangeTime(toLocalDateTimeInput(new Date()));
        // Pre-fill the correctable dates from what is stored. hold_end is only
        // pre-filled (and only shown) once the hold has actually been returned.
        setEditHoldStart(activeHoldEvent.hold_start ? toLocalDateTimeInput(new Date(activeHoldEvent.hold_start)) : "");
        setEditHoldEnd(activeHoldEvent.hold_end ? toLocalDateTimeInput(new Date(activeHoldEvent.hold_end)) : "");
      } else if (mode === "return") {
        setReturnDate(toLocalDateTimeInput(new Date()));
        setReturnNotes("");
        setDischargeUrls([]);
      }
    }
  }, [open, mode, activeHoldEvent]);

  const handleDischargeUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    setUploading(true);
    const added = [];
    try {
      for (const file of files) {
        const res = await uploadFileToSupabase(file, 'uploadResidentDocument', { resident_id: resident?.id });
        if (!res.success) throw new Error(res.error || 'Upload failed');
        added.push(res.file_url);
      }
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      // keep every file that did upload, even if a later one failed
      if (added.length) setDischargeUrls((prev) => [...prev, ...added]);
      setUploading(false);
    }
  };

  // Check if this is an AWOL/self-discharge reason for a MasterCare payer
  const isMasterCarePayer = payerCanonical?.includes('mastercare');
  const isAwolReason = holdReason === 'signed_out_self' || holdReason === 'awol_elopement';
  const requiresAwolConfirm = isAwolReason && isMasterCarePayer;

  const handlePlaceClick = () => {
    if (requiresAwolConfirm) {
      setAwolConfirmOpen(true);
    } else {
      handlePlace();
    }
  };

  const handlePlace = async (awolConfirmed = false) => {
    if (!resident?.id) return;
    const now = new Date(holdStart || new Date());

    // Validation when placing a hold that has already returned
    if (alreadyReturned) {
      if (!returnDate) {
        toast({
          title: "Return date required",
          description: "Please enter the return date & time.",
          variant: "destructive",
        });
        return;
      }
      const returnAt = new Date(returnDate);
      if (returnAt < now) {
        toast({
          title: "Invalid return date",
          description: "Return date & time must be on or after the hold start.",
          variant: "destructive",
        });
        return;
      }
      if (needsDischarge && !dischargeUrl) {
        toast({
          title: "Discharge document required",
          description: "Please upload the discharge document before marking as returned.",
          variant: "destructive",
        });
        return;
      }
    }

    setSaving(true);
    try {
      const profile = activeBillingProfile;
      await base44.entities.ResidentHoldEvent.create({
        resident_id: resident.id,
        billing_profile_id: profile?.id || null,
        payer_alias_id: resolvedAlias?.id || profile?.payer_alias_id || null,
        payer_alias_canonical: payerCanonical || null,
        payer_name: resolvedAlias?.alias || profile?.payer_name || null,
        hold_reason: holdReason,
        hold_reason_history: [{ reason: holdReason, notes: holdNotes || null, changed_at: now.toISOString() }],
        hold_start: now.toISOString(),
        status: alreadyReturned ? "returned" : "active",
        billing_paused: false,
        billing_impact_notes: impact.impactNotes,
        notes: holdNotes || null,
        ...(awolConfirmed ? {
          awol_mc_billing_confirmed: true,
          awol_confirmed_by: user?.email || 'unknown',
          awol_confirmed_at: now.toISOString(),
        } : {}),
        ...(alreadyReturned ? {
          hold_end: new Date(returnDate).toISOString(),
          return_notes: returnNotes || null,
          discharge_document_url: dischargeUrl || null,
          ...(dischargeUrls.length > 1 ? { discharge_document_urls: dischargeUrls } : {}), // only sent when there are several, so a single file works even before the column exists
          return_notification_sent: false,
          notification_sent: false,
          ...(dischargeUrl ? { discharge_doc_uploaded_at: new Date().toISOString() } : {}),
        } : {}),
      });
      qc.invalidateQueries({ queryKey: ["hold-events", resident.id] });
      qc.invalidateQueries({ queryKey: ["residents"] });
      toast({ title: alreadyReturned ? "Hold recorded as returned" : "Hold placed successfully" });
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  // A returned hold is edited for date corrections only — the ER -> Hospital ->
  // SNF status transition is meaningless once the resident is back.
  const isReturnedHold = mode === "update" && activeHoldEvent?.status === "returned";
  const canEditHoldEnd = mode === "update" && !!activeHoldEvent?.hold_end;

  // Validated live so the error appears as the value is typed and the Save
  // button reflects it. handleUpdate re-checks before writing — the disabled
  // button is a hint, not the gate.
  const dateErrors = useMemo(() => {
    if (mode !== "update" || !activeHoldEvent) return {};
    return validateHoldDates({
      holdStart: editHoldStart,
      holdEnd: canEditHoldEnd ? editHoldEnd : null,
      moveInDate: resident?.move_in_date || null,
    });
  }, [mode, activeHoldEvent, editHoldStart, editHoldEnd, canEditHoldEnd, resident?.move_in_date]);

  const hasDateErrors = Object.keys(dateErrors).length > 0;

  // hold_reason_history now carries two entry shapes: reason transitions
  // ({reason, notes, changed_at}) and date corrections ({field, old_value, ...}).
  // This chain is the ER -> Hospital -> SNF path, so it shows reason entries only;
  // corrections are rendered in full by HoldHistory.
  const reasonHistoryEntries = (activeHoldEvent?.hold_reason_history || []).filter(
    (h) => !isHoldFieldCorrection(h) && !isHoldNotesEdit(h)
  );

  const handleUpdate = async () => {
    if (!activeHoldEvent?.id) return;

    // Refuse the write outright. The entered value is left exactly as typed and
    // the inline error stays on screen — never silently clamped to a valid one.
    if (hasDateErrors) return;

    setSaving(true);
    try {
      const history = [...(activeHoldEvent.hold_reason_history || [])];

      // Reason/notes transition entry — only when something actually changed,
      // so opening the dialog purely to fix a date does not fabricate a status
      // change in the history.
      const reasonChanged = holdReason !== (activeHoldEvent.hold_reason || "");
      const notesChanged = (holdNotes || "") !== (activeHoldEvent.notes || "");
      if (!isReturnedHold && (reasonChanged || notesChanged)) {
        history.push({
          reason: holdReason,
          notes: holdNotes || null,
          changed_at: statusChangeTime ? new Date(statusChangeTime).toISOString() : new Date().toISOString(),
        });
      }

      // Date corrections: one audit entry per field that actually moved,
      // APPENDED to the existing history — prior entries are never rewritten.
      const nextDates = { hold_start: new Date(editHoldStart).toISOString() };
      if (canEditHoldEnd) nextDates.hold_end = new Date(editHoldEnd).toISOString();

      const dateAudit = buildHoldDateAuditEntries({
        previous: activeHoldEvent,
        next: nextDates,
        changedBy: user?.email,
      });
      history.push(...dateAudit);

      await base44.entities.ResidentHoldEvent.update(activeHoldEvent.id, {
        ...(isReturnedHold ? {} : { hold_reason: holdReason }),
        hold_reason_history: history,
        ...(isReturnedHold ? {} : { notes: holdNotes || null }),
        ...nextDates,
      });
      qc.invalidateQueries({ queryKey: ["hold-events", resident.id] });
      qc.invalidateQueries({ queryKey: ["residents"] });
      toast({
        title: dateAudit.length > 0 ? "Hold dates corrected" : "Hold updated",
        description: dateAudit.length > 0
          ? "The correction is recorded in the hold history. Billing recalculates on the next run."
          : undefined,
      });
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleReturn = async () => {
    if (!activeHoldEvent?.id) return;
    if (needsDischarge && !dischargeUrl) {
      toast({
        title: "Discharge document required",
        description: "Please upload the discharge document before marking as returned.",
        variant: "destructive",
      });
      return;
    }
    setSaving(true);
    try {
      await base44.entities.ResidentHoldEvent.update(activeHoldEvent.id, {
        status: "returned",
        hold_end: new Date(returnDate || new Date()).toISOString(),
        return_notes: returnNotes || null,
        discharge_document_url: dischargeUrl || null,
          ...(dischargeUrls.length > 1 ? { discharge_document_urls: dischargeUrls } : {}), // only sent when there are several, so a single file works even before the column exists
        return_notification_sent: false,
        ...(dischargeUrl ? { discharge_doc_uploaded_at: new Date().toISOString() } : {}),
      });
      qc.invalidateQueries({ queryKey: ["hold-events", resident.id] });
      qc.invalidateQueries({ queryKey: ["residents"] });
      toast({ title: "Resident marked as returned" });
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleOverrideReturn = async ({ reason, notes: overrideNotes, expectedDate }) => {
    if (!activeHoldEvent?.id) return;
    setSaving(true);
    try {
      await base44.entities.ResidentHoldEvent.update(activeHoldEvent.id, {
        status: "returned",
        hold_end: new Date(returnDate || new Date()).toISOString(),
        return_notes: returnNotes || null,
        discharge_document_url: null,
        return_notification_sent: false,
        discharge_override: true,
        discharge_pending_doc: true,
        discharge_override_reason: reason,
        discharge_override_notes: overrideNotes,
        discharge_override_expected_date: expectedDate,
        discharge_override_by: user?.email || "unknown",
        discharge_override_at: new Date().toISOString(),
        discharge_doc_reminders_sent: [],
        discharge_72h_escalated: false,
      });
      qc.invalidateQueries({ queryKey: ["hold-events", resident.id] });
      qc.invalidateQueries({ queryKey: ["residents"] });
      toast({ title: "Override return recorded", description: "Reminders will be sent at 24h, 48h, and 72h." });
      setOverrideDialogOpen(false);
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const titles = {
    place: "Place Resident on Hold",
    update: "Update Hold Status",
    return: "Mark Resident as Returned",
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{isReturnedHold ? "Correct Hold Dates" : (titles[mode] || "Hold")}</DialogTitle>
          </DialogHeader>

          {/* Billing Impact Preview — a live forecast keyed off "days out so
              far", so it is meaningless (and misleading) on a hold that has
              already been returned. That path is a date correction only. */}
          {!isReturnedHold && (
          <div className={`rounded-lg p-3 text-sm border ${
            impact.payerType === "recoup" ? "bg-blue-50 border-blue-200" :
            impact.payerType === "long_term" ? "bg-purple-50 border-purple-200" :
            "bg-muted border-border"
          }`}>
            <p className="font-medium mb-1 text-xs uppercase tracking-wide text-muted-foreground">
              Billing Impact
              {resolvedAlias?.alias ? ` — ${resolvedAlias.alias}` : activeBillingProfile?.payer_name ? ` — ${activeBillingProfile.payer_name}` : ""}
            </p>
            <ul className="space-y-0.5">
              {impact.lines.map((line, i) => (
                <li key={i} className="text-xs">{line}</li>
              ))}
            </ul>
          </div>
          )}

          <div className="space-y-4">
            {/* PLACE mode */}
            {mode === "place" && (
              <>
                <div>
                  <Label>Hold Start Date & Time *</Label>
                  <Input type="datetime-local" value={holdStart} onChange={e => setHoldStart(e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label>Reason *</Label>
                  <Select value={holdReason} onValueChange={setHoldReason}>
                    <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {HOLD_REASONS.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Notes</Label>
                  <Textarea value={holdNotes} onChange={e => setHoldNotes(e.target.value)} placeholder="Optional notes..." className="mt-1 min-h-[80px]" />
                </div>

                <div className="flex items-center gap-2">
                  <Checkbox
                    id="already-returned"
                    checked={alreadyReturned}
                    onCheckedChange={(checked) => setAlreadyReturned(checked === true)}
                  />
                  <Label htmlFor="already-returned" className="cursor-pointer">
                    Has this resident already returned to the home?
                  </Label>
                </div>

                {alreadyReturned && (
                  <div className="space-y-4 rounded-lg border border-border bg-muted/40 p-3">
                    <div>
                      <Label>Return Date & Time *</Label>
                      <Input type="datetime-local" value={returnDate} onChange={e => setReturnDate(e.target.value)} className="mt-1 w-full min-w-0 max-w-full" />
                    </div>
                    <div>
                      <Label>
                        Discharge Document
                        {needsDischarge
                          ? <span className="text-destructive ml-1">* (required for MasterCare)</span>
                          : <span className="text-muted-foreground ml-1 text-xs">(optional)</span>
                        }
                      </Label>
                      <div className="mt-1 flex items-center gap-2">
                        <input type="file" multiple id="discharge-upload-place" className="hidden" onChange={handleDischargeUpload} />
                        <Button size="sm" variant="outline" onClick={() => document.getElementById("discharge-upload-place").click()} disabled={uploading}>
                          {uploading ? "Uploading..." : dischargeUrl ? "Add more files" : "Upload Document(s)"}
                        </Button>
                        {dischargeUrl && <span className="text-xs text-emerald-600">✓ {dischargeUrls.length} file{dischargeUrls.length === 1 ? "" : "s"} uploaded</span>}
                      </div>
                    </div>
                    <div>
                      <Label>Return Notes</Label>
                      <Textarea value={returnNotes} onChange={e => setReturnNotes(e.target.value)} placeholder="Optional notes..." className="mt-1 min-h-[80px]" />
                    </div>
                  </div>
                )}
              </>
            )}

            {/* UPDATE mode */}
            {mode === "update" && activeHoldEvent && (
              <>
                {/* Date correction — the hold was almost always entered after
                    the fact, so the recorded start is routinely wrong. Editing
                    it here is a data-entry fix; billing re-derives from
                    hold_start on its next run. */}
                <div className="space-y-4 rounded-lg border border-border bg-muted/40 p-3">
                  <p className="text-xs uppercase tracking-wide text-muted-foreground font-medium">
                    Correct Hold Dates
                  </p>
                  <div>
                    <Label htmlFor="edit-hold-start">Hold Start (date &amp; time) *</Label>
                    <Input
                      id="edit-hold-start"
                      type="datetime-local"
                      value={editHoldStart}
                      onChange={e => setEditHoldStart(e.target.value)}
                      aria-invalid={!!dateErrors.hold_start}
                      className={`mt-1 ${dateErrors.hold_start ? "border-destructive focus-visible:ring-destructive" : ""}`}
                    />
                    {dateErrors.hold_start
                      ? <p className="mt-1 text-xs text-destructive">{dateErrors.hold_start}</p>
                      : <p className="mt-1 text-xs text-muted-foreground">When the resident actually left the home.</p>}
                  </div>
                  {canEditHoldEnd && (
                    <div>
                      <Label htmlFor="edit-hold-end">Return (date &amp; time) *</Label>
                      <Input
                        id="edit-hold-end"
                        type="datetime-local"
                        value={editHoldEnd}
                        onChange={e => setEditHoldEnd(e.target.value)}
                        aria-invalid={!!dateErrors.hold_end}
                        className={`mt-1 ${dateErrors.hold_end ? "border-destructive focus-visible:ring-destructive" : ""}`}
                      />
                      {dateErrors.hold_end
                        ? <p className="mt-1 text-xs text-destructive">{dateErrors.hold_end}</p>
                        : <p className="mt-1 text-xs text-muted-foreground">When the resident actually came back.</p>}
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Any change to these dates is recorded in the hold history with your name and the time of the change.
                  </p>
                </div>

                {!isReturnedHold && (
                  <>
                    <div>
                      <Label>Date & Time of Status Change *</Label>
                      <Input type="datetime-local" value={statusChangeTime} onChange={e => setStatusChangeTime(e.target.value)} className="mt-1" />
                    </div>
                    <div>
                      <Label>Update Reason *</Label>
                      <Select value={holdReason} onValueChange={setHoldReason}>
                        <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {HOLD_REASONS.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </>
                )}
                {reasonHistoryEntries.length > 0 && (
                  <div>
                    <Label className="text-xs text-muted-foreground">Status History</Label>
                    <div className="mt-1 flex flex-wrap gap-1 items-center">
                      {reasonHistoryEntries.map((h, i) => (
                        <React.Fragment key={i}>
                          <Badge variant="outline" className="text-xs">
                            {HOLD_REASONS.find(r => r.value === h.reason)?.label || h.reason}
                          </Badge>
                          {i < reasonHistoryEntries.length - 1 && (
                            <span className="text-xs text-muted-foreground">→</span>
                          )}
                        </React.Fragment>
                      ))}
                    </div>
                  </div>
                )}
                {!isReturnedHold && (
                  <div>
                    <Label>Notes</Label>
                    <Textarea value={holdNotes} onChange={e => setHoldNotes(e.target.value)} placeholder="Optional notes..." className="mt-1 min-h-[80px]" />
                  </div>
                )}
              </>
            )}

            {/* RETURN mode */}
            {mode === "return" && (
              <>
                <div>
                  <Label>Return Date & Time *</Label>
                  <Input type="datetime-local" value={returnDate} onChange={e => setReturnDate(e.target.value)} className="mt-1 w-full min-w-0 max-w-full" />
                </div>
                <div>
                  <Label>
                    Discharge Document
                    {needsDischarge
                      ? <span className="text-destructive ml-1">* (required for MasterCare)</span>
                      : <span className="text-muted-foreground ml-1 text-xs">(optional)</span>
                    }
                  </Label>
                  <div className="mt-1 flex items-center gap-2">
                    <input type="file" multiple id="discharge-upload" className="hidden" onChange={handleDischargeUpload} />
                    <Button size="sm" variant="outline" onClick={() => document.getElementById("discharge-upload").click()} disabled={uploading}>
                      {uploading ? "Uploading..." : dischargeUrl ? "Add more files" : "Upload Document(s)"}
                    </Button>
                    {dischargeUrl && <span className="text-xs text-emerald-600">✓ {dischargeUrls.length} file{dischargeUrls.length === 1 ? "" : "s"} uploaded</span>}
                  </div>
                </div>
                <div>
                  <Label>Return Notes</Label>
                  <Textarea value={returnNotes} onChange={e => setReturnNotes(e.target.value)} placeholder="Optional notes..." className="mt-1 min-h-[80px]" />
                </div>
              </>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            {mode === "place" && (
              <Button onClick={handlePlaceClick} disabled={saving || !holdStart}>
                {saving ? "Saving..." : "Place on Hold"}
              </Button>
            )}
            {mode === "update" && (
              <Button onClick={handleUpdate} disabled={saving || hasDateErrors}>
                {saving ? "Saving..." : isReturnedHold ? "Save Corrections" : "Update Hold"}
              </Button>
            )}
            {mode === "return" && (
              <>
                <Button onClick={handleReturn} disabled={saving || (needsDischarge && !dischargeUrl)}>
                  {saving ? "Saving..." : "Mark Returned"}
                </Button>
                {needsDischarge && !dischargeUrl && canOverride && (
                  <Button
                    variant="outline"
                    onClick={() => setOverrideDialogOpen(true)}
                    disabled={saving}
                    className="border-amber-400 text-amber-700 hover:bg-amber-50"
                  >
                    Override Return (No Discharge Document)
                  </Button>
                )}
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DischargeOverrideDialog
        open={overrideDialogOpen}
        onOpenChange={setOverrideDialogOpen}
        onConfirm={handleOverrideReturn}
        saving={saving}
      />

      {/* AWOL / Self-Discharge MasterCare Billing Confirmation */}
      <AlertDialog open={awolConfirmOpen} onOpenChange={setAwolConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-amber-700">
              ⚠ MasterCare Billing Will Continue
            </AlertDialogTitle>
            <AlertDialogDescription className="text-foreground space-y-2">
              <p>
                Hold reason <strong>"{HOLD_REASONS.find(r => r.value === holdReason)?.label || holdReason}"</strong> does not trigger MasterCare hold notifications or billing adjustments.
              </p>
              <p>
                <strong>MasterCare billing will continue at full rate.</strong> Confirm this is correct before proceeding.
              </p>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setAwolConfirmOpen(false)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-amber-600 hover:bg-amber-700 text-white"
              onClick={() => {
                setAwolConfirmOpen(false);
                handlePlace(true);
              }}
            >
              Confirm — Save Hold
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}