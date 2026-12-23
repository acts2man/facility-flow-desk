import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { RESIDENT_STATUSES } from "@/lib/residentStatus";
import { DISCHARGE_TYPES, DISCHARGE_STATUSES as DISCHARGE_STATUS_VALUES, statusForDischargeType } from "@/lib/dischargeTypes";
import { logActivity } from "@/lib/activityLog";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { Upload, Ban } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { canManageDoNotReadmit } from "@/lib/doNotReadmit";
import { canTransferOrDischargeResident } from "@/lib/permissions";
import { CODE_STATUS_OPTIONS, CODE_STATUS_NONE } from "@/lib/codeStatus";
import { todayLA } from "@/lib/dateLA";
import { PROFILE_EDIT_MOVE_IN_NOTE } from "@/lib/moveInCorrection";
import StopBedLeasePayoutPrompt from "@/components/residents/StopBedLeasePayoutPrompt";
import { fetchProfilesForDischargeAudit, logDischargeAudit } from "@/lib/dischargeAudit";
import { displayActor } from "@/lib/billingAudit";
import { emailError, EMAIL_ERROR_MESSAGE } from "@/lib/emailValidation";
import DuplicatePersonStop, { DuplicateReactivateHost } from "@/components/duplicates/DuplicatePersonStop";
import { useDuplicatePersonCheck } from "@/hooks/useDuplicatePersonCheck";
import { isDuplicateError } from "@/lib/duplicateCheck";
import SignedImage from "@/components/ui/SignedImage";

export default function ResidentEditDialog({ open, onOpenChange, resident }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualFunctionalRole, actualUser } = useAuth();
  const canEditDnr = canManageDoNotReadmit(actualFunctionalRole, actualUser?.role);
  // Picking Discharged / Deceased below runs discharge_resident. Placement agents do not discharge residents (owner
  // decision 2026-11-28), so for that role those two options are not offered (a resident who is ALREADY discharged keeps
  // showing it) and the save refuses. Every other role sees exactly the list it saw before.
  const canDischarge = canTransferOrDischargeResident(actualFunctionalRole);
  const [form, setForm] = useState({});
  // Do-Not-Readmit is kept OUT of `form` on purpose: its columns are added by a
  // manual migration, so we only ever send them when the user actually changes
  // the flag (see updateMutation). Pre-migration, untouched edits then never
  // reference the columns and can't 500.
  const [dnrOn, setDnrOn] = useState(false);
  const [dnrReason, setDnrReason] = useState("");
  const [leadMatchDialog, setLeadMatchDialog] = useState(null); // { lead, choice: null|true|false }
  const [checkingMatch, setCheckingMatch] = useState(false);
  // Linked payout-stop prompt shown after a discharge when the resident still
  // has an active bed-lease payout rate. { rate, dischargeDate }.
  const [stopPayoutPrompt, setStopPayoutPrompt] = useState(null);
  // Discharge inputs — only rendered (and only required) when the status change
  // is actually a discharge transition. Both are mandatory: discharge_resident
  // rejects a null/future date and an unknown type.
  const [dischargeDate, setDischargeDate] = useState("");
  const [dischargeType, setDischargeType] = useState("");
  const isNewResident = !resident;
  // Duplicate person check — create only (the database guards INSERT).
  const dup = useDuplicatePersonCheck({
    firstName: form.first_name, lastName: form.last_name, dob: form.date_of_birth,
    enabled: open && isNewResident,
    onCloseForm: () => onOpenChange(false),
  });

  const formatDateForInput = (dateStr) => {
    if (!dateStr) return "";
    // Handle MM/DD/YYYY or YYYY-MM-DD format
    if (dateStr.includes("/")) {
      const [m, d, y] = dateStr.split("/");
      return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    }
    return dateStr;
  };

  useEffect(() => {
    if (resident) {
      setForm({
        first_name: resident.first_name || "",
        middle_name: resident.middle_name || "",
        last_name: resident.last_name || "",
        date_of_birth: formatDateForInput(resident.date_of_birth),
        gender: resident.gender || "",
        status: resident.status || "new",
        move_in_date: formatDateForInput(resident.move_in_date),
        placement_type: resident.placement_type || "",
        primary_diagnosis: resident.primary_diagnosis || "",
        health_summary: resident.health_summary || "",
        allergies: resident.allergies || "",
        code_status: resident.code_status || "",
        responsible_party_name: resident.responsible_party_name || "",
        responsible_party_phone: resident.responsible_party_phone || "",
        responsible_party_email: resident.responsible_party_email || "",
        lead_source: resident.lead_source || "",
        assigned_agent: resident.assigned_agent || "",
        profile_image_url: resident.profile_image_url || "",
        sms_opt_in: !!resident.sms_opt_in,
        sms_phone: resident.sms_phone || "",
        llc_id: resident.llc_id || "",
      });
    }
  }, [resident]);

  // Reset the Do-Not-Readmit toggle from the resident every time the dialog
  // opens, so a cancelled change never persists into the next open. Defensive
  // reads — undefined pre-migration reads as "not flagged".
  useEffect(() => {
    if (open && resident) {
      setDnrOn(resident.do_not_readmit === true);
      setDnrReason(resident.do_not_readmit_reason || "");
      // Never carry a discharge date/type across opens — each discharge must be
      // entered deliberately.
      setDischargeDate("");
      setDischargeType("");
    }
  }, [open, resident]);

  const DISCHARGE_STATUSES = new Set(DISCHARGE_STATUS_VALUES);

  // Picking a discharge status here is a DISCHARGE, not a field edit — it runs
  // the atomic discharge_resident RPC. That RPC requires a real discharge date
  // and a discharge type, so the form collects both instead of silently
  // stamping today's date (which is what the old path did).
  const isDischargeTransition =
    !!resident && !DISCHARGE_STATUSES.has(resident.status) && DISCHARGE_STATUSES.has(form.status);
  const dischargeReady = !isDischargeTransition || (!!dischargeDate && !!dischargeType);

  // Email format is validated ON SAVE ONLY (see src/lib/emailValidation.js).
  const [rpEmailError, setRpEmailError] = useState(null);

  const saveMutation = useMutation({
    mutationFn: async (data) => {
      // For new residents, check for lead matches first
      if (isNewResident && form.first_name && form.last_name && !leadMatchDialog) {
        setCheckingMatch(true);
        try {
          const res = await base44.functions.invoke("linkResidentToLeadMatch", {
            action: "find_lead_match",
            resident_first_name: form.first_name,
            resident_last_name: form.last_name,
            resident_dob: form.date_of_birth || null,
          });
          if (res.data?.matches?.length > 0) {
            setLeadMatchDialog({ lead: res.data.matches[0], choice: null });
            setCheckingMatch(false);
            return; // Pause save, wait for dialog choice
          }
        } catch (err) {
          console.error("Lead match check failed:", err);
        }
        setCheckingMatch(false);
      }

      // Create new resident
      const newResident = await base44.entities.Resident.create({
        ...dup.overrideFields(),
        // Linking to the matched lead: the duplicate guard ignores that lead.
        ...(leadMatchDialog?.choice === true && leadMatchDialog?.lead ? { source_lead_id: leadMatchDialog.lead.id } : {}),
        first_name: data.first_name,
        last_name: data.last_name,
        middle_name: data.middle_name || null,
        date_of_birth: data.date_of_birth || null,
        gender: data.gender || null,
        status: data.status || "new",
        move_in_date: data.move_in_date || null,
        placement_type: data.placement_type || null,
        primary_diagnosis: data.primary_diagnosis || null,
        health_summary: data.health_summary || null,
        allergies: data.allergies || null,
        code_status: data.code_status || null,
        responsible_party_name: data.responsible_party_name || null,
        responsible_party_phone: data.responsible_party_phone || null,
        responsible_party_email: data.responsible_party_email || null,
        lead_source: data.lead_source || null,
        assigned_agent: data.assigned_agent || null,
        sms_opt_in: !!data.sms_opt_in,
        sms_phone: data.sms_phone || null,
        resident_match_key: `${data.first_name.toLowerCase().trim()}|${data.last_name.toLowerCase().trim()}|${data.date_of_birth || ""}`,
      });

      // If lead was chosen to be linked, link it now
      if (leadMatchDialog?.choice === true && leadMatchDialog?.lead) {
        await base44.entities.Lead.update(leadMatchDialog.lead.id, {
          converted_resident_id: newResident.id,
        });
      }

      return newResident;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["leads"] });
      toast({ title: isNewResident ? "Resident created" : "Resident updated" });
      setLeadMatchDialog(null);
      onOpenChange(false);
    },
    onError: (err) => {
      if (isDuplicateError(err)) dup.checkNow();
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const handleLeadMatchChoice = (choice) => {
    setLeadMatchDialog({ ...leadMatchDialog, choice });
    if (choice !== null) {
      // Continue with save
      saveMutation.mutate(form);
    }
  };

  const updateMutation = useMutation({
    mutationFn: async (data) => {
      const prev = resident.status;
      const isDischarge = !DISCHARGE_STATUSES.has(prev) && DISCHARGE_STATUSES.has(data.status);
      if (isDischarge && !canDischarge) {
        throw new Error("Discharging a resident is not available for your role.");
      }
      if (isDischarge && (!dischargeDate || !dischargeType)) {
        throw new Error("A discharge date and discharge type are required to discharge a resident.");
      }

      // ── Do-Not-Readmit patch ──────────────────────────────────────────────
      // Built ONLY when the user (with permission) actually changed the flag or
      // its reason. When unchanged, the DNR columns are never referenced, so
      // ordinary edits keep working even before the migration is run. Turning
      // ON requires a reason and stamps who/when; turning OFF clears everything.
      const prevDnr = resident.do_not_readmit === true;
      const prevDnrReason = resident.do_not_readmit_reason || "";
      const dnrChanged =
        canEditDnr &&
        (dnrOn !== prevDnr || (dnrOn && dnrReason.trim() !== prevDnrReason.trim()));
      let dnrPatch = null;
      if (dnrChanged) {
        if (dnrOn) {
          if (!dnrReason.trim()) {
            throw new Error("A reason is required when flagging a resident Do Not Readmit.");
          }
          dnrPatch = {
            do_not_readmit: true,
            do_not_readmit_reason: dnrReason.trim(),
            do_not_readmit_set_at: new Date().toISOString(),
            do_not_readmit_set_by: actualUser?.email || null,
          };
        } else {
          dnrPatch = {
            do_not_readmit: false,
            do_not_readmit_reason: null,
            do_not_readmit_set_at: null,
            do_not_readmit_set_by: null,
          };
        }
      }

      // A discharge transition is handed WHOLE to discharge_resident: it owns
      // resident.status, the discharge fields, the bed/room pointers, the stay,
      // the assignment, the bed release, the recurring-billing deactivation,
      // the final invoices and the resident_status_history row — in one
      // transaction. This dialog must not half-do any of that itself, which is
      // exactly how residents ended up discharged with no discharge_date and an
      // open stay.
      //
      // Billing is NOT a separate step and cannot be skipped: the RPC always
      // generates final invoices through the discharge date, and the bed is
      // released unconditionally. Results arrive as `invoices` and `skipped`.
      //
      // Validation failures RAISE server-side, so `invoke` throws with the real
      // message and nothing was written.
      let dischargeResult = null;
      if (isDischarge) {
        // Snapshot the billing profiles this discharge is about to close, BEFORE
        // it runs: the RPC returns only a count, and afterwards every one of
        // them reads back inactive, so this is the only way the billing audit
        // trail can name which payers were stopped. Never throws — an empty
        // snapshot just means those per-profile rows are skipped.
        const profilesBefore = await fetchProfilesForDischargeAudit(resident.id);

        const dischargeRes = await base44.functions.invoke("dischargeResident", {
          resident_id: resident.id,
          discharge_date: dischargeDate,
          discharge_type: dischargeType,
          reason: null,
        });
        if (!dischargeRes.data?.success) {
          throw new Error(dischargeRes.data?.reason || dischargeRes.data?.error || "Discharge failed. Resident status was NOT changed.");
        }
        dischargeResult = dischargeRes.data;

        // Billing audit trail — a discharge ends every active billing profile
        // and mints the final invoices, and none of it used to reach
        // billing_audit_log (the table the Billing Audit Trail card renders).
        // Additive and best-effort: the RPC has already committed and every
        // write inside is individually wrapped, so a logging failure can never
        // fail or roll back the discharge.
        await logDischargeAudit({
          residentId: resident.id,
          dischargeDate,
          dischargeType,
          reason: null,
          previousStatus: prev,
          result: dischargeResult,
          profilesBefore,
          performedBy: actualUser ? displayActor(actualUser) : undefined,
        });
      }

      // Sanitize before update: the raw form sends "" for any unset optional
      // field, and typed/constrained Postgres columns reject "" (e.g. date
      // columns, and the resident_placement_type_check constraint). Convert every
      // empty-string value to null, EXCEPT the required fields (first_name,
      // last_name, status) which must never be nulled. Same fields are sent
      // otherwise — this mirrors the create path's `|| null` handling.
      const REQUIRED_KEYS = new Set(["first_name", "last_name", "status"]);
      const payload = Object.fromEntries(
        Object.entries(data).map(([k, v]) =>
          [k, v === "" && !REQUIRED_KEYS.has(k) ? null : v]
        )
      );
      // On a discharge the RPC already set the status (and it may not be the one
      // picked here — 'voluntary_left'/'evicted' land on 'discharged'). Writing
      // the form value back over it would undo that, so status is dropped from
      // the patch and the remaining field edits are saved as normal.
      if (isDischarge) delete payload.status;

      const result = await base44.entities.Resident.update(
        resident.id,
        dnrPatch ? { ...payload, ...dnrPatch } : payload,
      );
      // Log status change if it changed. On a discharge, discharge_resident has
      // already written the resident_status_history row (with the discharge date,
      // type and actor) — writing another here would double-log it.
      if (prev !== data.status) {
        if (!isDischarge) {
          await base44.entities.ResidentStatusHistory.create({
            resident_id: resident.id,
            previous_status: prev,
            new_status: data.status,
          });
        }
        logActivity({
          action_type: "resident_transferred",
          entity_type: "Resident",
          entity_id: resident.id,
          description: isDischarge
            ? `Discharged (${dischargeType}) on ${dischargeDate}; status ${prev} → ${dischargeResult?.status_set}`
            : `Status changed from ${prev} to ${data.status}`,
        });
      }

      // Resolve open verify-new-resident alerts on any discharge transition.
      // Wrapped so a resolve failure cannot block the discharge.
      if (isDischarge) {
        try {
          const ckBilling = `verify_new_resident_billing_${resident.id}`;
          const ckSetup = `verify_new_resident_setup_${resident.id}`;
          const openAlerts = [
            ...(await base44.entities.SystemAlert.filter({ context_key: ckBilling, resolved_at: null }).catch(() => [])),
            ...(await base44.entities.SystemAlert.filter({ context_key: ckSetup, resolved_at: null }).catch(() => [])),
          ];
          for (const a of openAlerts) {
            await base44.entities.SystemAlert.update(a.id, {
              resolved_at: new Date().toISOString(),
              resolved_by: 'discharge_inline',
            });
          }
        } catch (resolveErr) {
          console.warn("[ResidentEditDialog] Verify alert auto-resolve failed (non-blocking):", resolveErr);
        }
      }

      // After a discharge, check whether the resident still has an active
      // bed-lease payout rate (status='active', no effective_end) — the exact
      // guard the stop_bed_lease_payouts RPC uses. If so, we surface a linked
      // prompt so staff can stop payouts in the same flow instead of re-doing
      // the move-out by hand on the Bed-Lease side. Non-blocking: a lookup
      // failure never holds up the discharge.
      let bedLeaseStop = null;
      if (isDischarge) {
        try {
          const rates = await base44.entities.BedLeasePayoutRate.filter({
            resident_id: resident.id,
            status: "active",
          });
          const activeRate = (rates || []).find(r => !r.effective_end);
          if (activeRate) bedLeaseStop = { rate: activeRate, dischargeDate };
        } catch (rateErr) {
          console.warn("[ResidentEditDialog] Bed-lease payout-rate lookup failed (non-blocking):", rateErr);
        }
      }

      return { result, bedLeaseStop, dischargeResult };
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["bed-lease-active-rate", resident.id] });
      toast({ title: "Resident updated" });

      // Billing always runs inside discharge_resident, so a discharge here has
      // already minted (or deliberately skipped) invoices. Surface both — staff
      // discharging from this dialog otherwise never see what billed.
      if (data?.dischargeResult) {
        const invoices = data.dischargeResult.invoices || [];
        const skipped = data.dischargeResult.skipped || [];
        toast({
          title: invoices.length
            ? `Final invoice: ${invoices.length} generated`
            : "Final invoice: nothing to bill",
          description: skipped.map(s => `${s.payer}: ${s.reason}`).join(" · ") || undefined,
        });
      }
      // If a discharge left an active bed-lease payout rate, hand off to the
      // linked stop-payouts prompt (rendered as a sibling dialog) instead of
      // closing outright. Otherwise close as usual.
      if (data?.bedLeaseStop) {
        setStopPayoutPrompt(data.bedLeaseStop);
        onOpenChange(false);
      } else {
        onOpenChange(false);
      }
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const f = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  const [photoUploading, setPhotoUploading] = useState(false);

  const handlePhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setPhotoUploading(true);
    try {
      // Upload straight to Supabase Storage (resident-photos bucket) via the
      // client-side helper. The base64 + base44.functions.invoke path is dead
      // off-platform (uploadResidentPhotoToSupabase is unrouted and throws).
      const result = await uploadFileToSupabase(file, 'uploadResidentPhotoToSupabase', { resident_id: resident.id });
      if (!result.success) throw new Error(result.error || "Upload failed");
      // Save URL to form and database
      setForm({ ...form, profile_image_url: result.publicUrl });
      await base44.entities.Resident.update(resident.id, { profile_image_url: result.publicUrl });
      qc.invalidateQueries({ queryKey: ["residents"] });
      toast({ title: "Photo uploaded" });
    } catch (err) {
      console.error("Upload error:", err);
      toast({ title: "Error uploading photo", description: err.message, variant: "destructive" });
    } finally {
      setPhotoUploading(false);
    }
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Edit Resident</DialogTitle></DialogHeader>
        <div className="space-y-5">

          {/* Identity */}
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Identity</p>
            <div className="grid grid-cols-3 gap-3">
              <div><Label>First Name *</Label><Input value={form.first_name || ""} onChange={f("first_name")} /></div>
              <div><Label>Middle Name</Label><Input value={form.middle_name || ""} onChange={f("middle_name")} /></div>
              <div><Label>Last Name *</Label><Input value={form.last_name || ""} onChange={f("last_name")} /></div>
            </div>
            <div className="grid grid-cols-3 gap-3 mt-3">
              <div><Label>Date of Birth</Label><Input type="date" value={form.date_of_birth || ""} onChange={f("date_of_birth")} /></div>
              <div>
                <Label>Gender</Label>
                <Select value={form.gender || ""} onValueChange={v => setForm({ ...form, gender: v })}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="male">Male</SelectItem>
                    <SelectItem value="female">Female</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Photo</Label>
                <div className="flex gap-2 items-center">
                  <label className="flex-1 cursor-pointer">
                    <div className="border border-input rounded-md px-3 py-2 text-sm flex items-center justify-center gap-2 hover:bg-accent transition-colors">
                      <Upload className="w-4 h-4" />
                      <span>{photoUploading ? "Uploading..." : "Upload Photo"}</span>
                    </div>
                    <input type="file" accept="image/*" onChange={handlePhotoUpload} disabled={photoUploading} className="hidden" />
                  </label>
                  {form.profile_image_url && <SignedImage src={form.profile_image_url} alt="Preview" className="w-10 h-10 rounded object-cover" />}
                </div>
              </div>
            </div>
          </div>

          {/* Status & Placement */}
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Status & Placement</p>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>Status</Label>
                <Select value={form.status || "new"} onValueChange={v => setForm({ ...form, status: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {RESIDENT_STATUSES
                      .filter(s => canDischarge || !DISCHARGE_STATUSES.has(s.value) || s.value === resident?.status)
                      .map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Move-In Date</Label>
                <Input type="date" value={form.move_in_date || ""} onChange={f("move_in_date")} />
                {resident?.id && (form.move_in_date || "") !== (formatDateForInput(resident.move_in_date) || "") && (
                  <p className="text-xs text-amber-700 mt-1">{PROFILE_EDIT_MOVE_IN_NOTE}</p>
                )}
              </div>
              <div>
                <Label>Placement Type</Label>
                <Select value={form.placement_type || ""} onValueChange={v => setForm({ ...form, placement_type: v })}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="in_house">In House</SelectItem>
                    <SelectItem value="bed_lease">Bed Lease</SelectItem>
                    <SelectItem value="transferred">Transferred</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Discharge transition — required inputs. Choosing a discharge
                status here runs the atomic discharge_resident RPC on save; it
                refuses a missing/future date or an unknown type, so both are
                collected up front instead of being defaulted behind the user's
                back (which is how discharges landed with no discharge_date). */}
            {isDischargeTransition && (
              <div className="mt-3 rounded-md border border-orange-300 bg-orange-50/60 p-3 space-y-3">
                <p className="text-sm font-semibold text-orange-900">
                  This discharges {resident?.first_name} {resident?.last_name}
                </p>
                <p className="text-xs text-orange-900">
                  Saving closes their stay and active assignment, releases the bed, deactivates recurring billing,
                  and generates final invoice(s) through the discharge date. The final invoicing runs as part of
                  this save and cannot be skipped.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Discharge Date *</Label>
                    <Input
                      type="date"
                      max={todayLA()}
                      value={dischargeDate}
                      onChange={e => setDischargeDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label>Discharge Type *</Label>
                    <Select value={dischargeType} onValueChange={setDischargeType}>
                      <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                      <SelectContent>
                        {DISCHARGE_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {dischargeType && statusForDischargeType(dischargeType) !== form.status && (
                  <p className="text-xs text-orange-900">
                    Status will be saved as <span className="font-semibold">{statusForDischargeType(dischargeType)}</span> —
                    the discharge routine only sets <em>discharged</em> or <em>deceased</em>. The destination is recorded as the discharge type.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Do Not Readmit — gated to roles that can edit resident status.
              Distinct from medical DNR (dnr_status on assessments). */}
          {!isNewResident && canEditDnr && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Do Not Readmit</p>
              <div className="rounded-md border border-red-200 bg-red-50/40 p-3 space-y-3">
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    id="do_not_readmit"
                    checked={dnrOn}
                    onChange={(e) => setDnrOn(e.target.checked)}
                    className="w-4 h-4 mt-0.5 accent-red-600"
                  />
                  <div>
                    <Label htmlFor="do_not_readmit" className="cursor-pointer flex items-center gap-1.5 text-red-800 font-semibold">
                      <Ban className="w-4 h-4" />
                      Flag Do Not Readmit
                    </Label>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Blocks admission/placement of this resident with an override warning. Not the medical DNR (Do Not Resuscitate).
                    </p>
                  </div>
                </div>
                {dnrOn && (
                  <div>
                    <Label className="text-red-800">Reason *</Label>
                    <textarea
                      className="w-full min-h-[64px] rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      value={dnrReason}
                      onChange={(e) => setDnrReason(e.target.value)}
                      placeholder="Why must this resident not be readmitted? (required)"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Health */}
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Health</p>
            <div className="space-y-3">
              <div><Label>Primary Diagnosis</Label><Input value={form.primary_diagnosis || ""} onChange={f("primary_diagnosis")} /></div>
              <div>
                <Label>Allergies</Label>
                <textarea
                  className="w-full min-h-[72px] rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  value={form.allergies || ""}
                  onChange={f("allergies")}
                  placeholder="e.g. Keflex, lactose, NSAIDs"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Leave blank only if allergies have not been documented. If the resident has no known allergies, enter: NKDA
                </p>
              </div>
              <div>
                <Label>Code Status</Label>
                {/* Blank maps to null. Radix rejects an empty-string item value,
                    so the "not specified" row uses the CODE_STATUS_NONE sentinel
                    and is translated back to "" here (the update path's
                    ""→null sanitizer then writes NULL). */}
                <Select
                  value={form.code_status || CODE_STATUS_NONE}
                  onValueChange={v => setForm({ ...form, code_status: v === CODE_STATUS_NONE ? "" : v })}
                >
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={CODE_STATUS_NONE}>—</SelectItem>
                    {CODE_STATUS_OPTIONS.map(o => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Health Summary</Label>
                <textarea
                  className="w-full min-h-[72px] rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  value={form.health_summary || ""}
                  onChange={f("health_summary")}
                  placeholder="Brief health notes..."
                />
              </div>
            </div>
          </div>

          {/* Responsible Party */}
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Personal Contact / Responsible Party</p>
            <div className="grid grid-cols-3 gap-3">
              <div><Label>Name</Label><Input value={form.responsible_party_name || ""} onChange={f("responsible_party_name")} /></div>
              <div><Label>Phone</Label><Input value={form.responsible_party_phone || ""} onChange={f("responsible_party_phone")} /></div>
              <div>
                <Label>Email</Label>
                <Input
                  type="email"
                  value={form.responsible_party_email || ""}
                  onChange={e => { f("responsible_party_email")(e); setRpEmailError(null); }}
                  className={rpEmailError ? "border-red-500 focus-visible:ring-red-500" : undefined}
                  aria-invalid={!!rpEmailError}
                />
                {rpEmailError && <p className="text-xs text-red-600 mt-1">{EMAIL_ERROR_MESSAGE}</p>}
              </div>
            </div>
          </div>

          {/* Admin / Lead */}
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Admin</p>
            <div className="grid grid-cols-3 gap-3">
              <div><Label>Lead Source</Label><Input value={form.lead_source || ""} onChange={f("lead_source")} /></div>
              <div><Label>Assigned Agent</Label><Input value={form.assigned_agent || ""} onChange={f("assigned_agent")} /></div>
              <div>
                <Label>LLC ID</Label>
                <Input value={form.llc_id || ""} readOnly className="bg-muted text-muted-foreground cursor-not-allowed" title="Auto-derived from facility assignment" />
                <p className="text-xs text-muted-foreground mt-1">Set automatically from facility</p>
              </div>
            </div>
            <div className="flex items-center gap-3 mt-3">
              <input type="checkbox" id="sms_opt_in" checked={!!form.sms_opt_in} onChange={e => setForm({ ...form, sms_opt_in: e.target.checked })} className="w-4 h-4" />
              <Label htmlFor="sms_opt_in" className="cursor-pointer">SMS Opt-In</Label>
              {form.sms_opt_in && <Input placeholder="SMS phone" value={form.sms_phone || ""} onChange={f("sms_phone")} className="max-w-[180px]" />}
            </div>
          </div>
        </div>

        {isNewResident && <DuplicatePersonStop check={dup} />}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={async () => {
            const emailProblem = emailError(form.responsible_party_email);
            if (emailProblem) { setRpEmailError(emailProblem); return; }
            setRpEmailError(null);
            if (isNewResident) {
              const { blocked } = await dup.checkNow();
              if (blocked) return;
              saveMutation.mutate(form);
            } else {
              updateMutation.mutate(form);
            }
          }} disabled={!form.first_name || !form.last_name || saveMutation.isPending || updateMutation.isPending || checkingMatch || (!isNewResident && canEditDnr && dnrOn && !dnrReason.trim()) || !dischargeReady || (isNewResident && dup.saveBlocked)}>
            {checkingMatch ? "Checking..." : saveMutation.isPending || updateMutation.isPending ? "Saving..." : isNewResident ? "Create Resident" : "Save Changes"}
          </Button>
        </DialogFooter>

        {/* Lead Match Dialog */}
        <Dialog open={!!leadMatchDialog && leadMatchDialog.choice === null} onOpenChange={(open) => { if (!open) setLeadMatchDialog(null); }}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>Match Found in Pipeline</DialogTitle>
            </DialogHeader>
            {leadMatchDialog?.lead && (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  This resident matches a lead in the placement pipeline:
                </p>
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg space-y-1 text-sm">
                  <p className="font-semibold text-foreground">{leadMatchDialog.lead.first_name} {leadMatchDialog.lead.last_name}</p>
                  {leadMatchDialog.lead.date_of_birth && (
                    <p className="text-muted-foreground">DOB: {leadMatchDialog.lead.date_of_birth}</p>
                  )}
                  {leadMatchDialog.lead.status && (
                    <p className="text-muted-foreground">Stage: <span className="capitalize font-medium">{leadMatchDialog.lead.status.replace(/_/g, " ")}</span></p>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">
                  Linking will connect this resident record to the pipeline lead so activation and billing setup can be completed from the placement side.
                </p>
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => handleLeadMatchChoice(false)}>No, Create Separately</Button>
              <Button className="bg-primary hover:bg-primary/90" onClick={() => handleLeadMatchChoice(true)}>Yes, Link Them</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>

    {/* Reactivation wizard picked from the duplicate panel; a sibling so it
        survives the form closing. */}
    <DuplicateReactivateHost check={dup} />

    {/* Linked payout-stop prompt — shown after a discharge that left an active
        bed-lease payout rate. Rendered as a sibling so it survives the edit
        dialog closing. */}
    {stopPayoutPrompt && resident && (
      <StopBedLeasePayoutPrompt
        resident={{ id: resident.id, name: `${resident.first_name || ""} ${resident.last_name || ""}`.trim() }}
        rate={stopPayoutPrompt.rate}
        dischargeDate={stopPayoutPrompt.dischargeDate}
        onClose={() => setStopPayoutPrompt(null)}
      />
    )}
    </>
  );
}