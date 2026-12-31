// PCP save logic for the activation wizard and the Edit Primary Care Physician
// dialog, moved here unchanged from ActivationWizard.jsx / PCPSection.jsx so it
// can be run by tests. The data client (the base44 alias → Supabase) is passed
// in, never imported, so a test can hand in a recording fake.
import { PCP_STATUS_MEDICARE, medicarePcpUpdates, resolveOverrideAlertsForMedicare } from "@/lib/pcpStatus";

const hasAddress = (resident) => Object.prototype.hasOwnProperty.call(resident || {}, "pcp_address");
const hasNotes = (resident) => Object.prototype.hasOwnProperty.call(resident || {}, "pcp_notes");

// ─── Activation wizard ───────────────────────────────────────────────────────

/** Resident fields the wizard writes for the PCP step. */
export function wizardPcpResidentUpdates(draft, resident) {
  const residentUpdates = { pcp_status: draft?.pcp_choice || null };
  if (draft?.pcp_choice === "cheema") {
    residentUpdates.cheema_pcp = true;
    residentUpdates.cheema_appt_date = draft.cheema_appt_date || null;
    residentUpdates.cheema_appt_time = draft.cheema_appt_time || null;
  } else if (draft?.pcp_choice === "existing") {
    residentUpdates.cheema_pcp = false;
    residentUpdates.current_pcp_name = draft.current_pcp_name || null;
    residentUpdates.current_pcp_phone = draft.current_pcp_phone || null;
    residentUpdates.pcp_appointment_date = draft.pcp_appointment_date || null;
    residentUpdates.pcp_appointment_time = draft.pcp_appointment_time || null;
  } else if (draft?.pcp_choice === "override") {
    residentUpdates.cheema_pcp = false;
    residentUpdates.pcp_override_reason = draft.pcp_override_reason || null;
    residentUpdates.pcp_override_reason_category = draft.pcp_override_reason_category || null;
    residentUpdates.pcp_override_expires_at = draft.pcp_override_expires_at || null;
    residentUpdates.pcp_override_resolved_at = null;
    residentUpdates.pcp_override_by = resident?.created_by || "staff";
    residentUpdates.pcp_override_date = new Date().toISOString();
  } else if (draft?.pcp_choice === "unknown") {
    residentUpdates.pcp_status = "unknown";
  } else if (draft?.pcp_choice === PCP_STATUS_MEDICARE) {
    // Medicare: no PCP required. Optional chosen doctor only; no
    // appointment, bypass fields or alert. pcp_address is written only
    // once the column exists (select * returns the key).
    Object.assign(residentUpdates, medicarePcpUpdates(draft, { hasAddressColumn: hasAddress(resident), hasNotesColumn: hasNotes(resident) }));
  }
  return residentUpdates;
}

/**
 * Whether the PCP step's fields are complete enough for Next.
 * Cheema/PCP appointment date+time are OPTIONAL in both new_move_in and
 * existing_resident_import modes — the resident may already be a Cheema
 * patient with no known next appointment, or the date may simply be unknown
 * at the time of activation. Medicare needs nothing (chosen doctor optional).
 */
export function pcpStepFieldsOk(draft) {
  if (draft?.pcp_choice === "cheema") return true;
  if (draft?.pcp_choice === "existing") return !!draft?.current_pcp_name?.trim() && !!draft?.current_pcp_phone?.trim();
  // P2.5b: bypass requires a categorical reason ONLY. Notes
  // (pcp_override_reason) are optional and the expiration
  // date is optional (blank = permanent bypass).
  if (draft?.pcp_choice === "override") return !!draft?.pcp_override_reason_category;
  return true;
}

/**
 * PCP alerts after the wizard's resident save. existing_resident_import
 * "Already Cheema" / "Has existing PCP" record current state and do not
 * surface an appointment-scheduled alert — only invoke firePCPAlert for the
 * override path (which raises the canonical pcp_override alert) and the
 * new-move-in scheduled paths. firePCPAlert calls are not awaited, as before.
 */
export async function fireWizardPcpAlerts(client, { draft, residentId, resName }) {
  const isExistingImport = draft?.activation_mode === "existing_resident_import";
  if (draft?.pcp_choice === "override") {
    client.functions.invoke('firePCPAlert', {
      pcp_choice: draft.pcp_choice, resident_id: residentId, res_name: resName,
      pcp_override_reason: draft.pcp_override_reason,
    }).catch(err => console.error("PCP alert failed:", err));
  } else if (!isExistingImport && (draft?.pcp_choice === "cheema" || draft?.pcp_choice === "existing")) {
    client.functions.invoke('firePCPAlert', {
      pcp_choice: draft.pcp_choice, resident_id: residentId, res_name: resName,
      cheema_appt_date: draft.cheema_appt_date, cheema_appt_time: draft.cheema_appt_time,
      pcp_appointment_date: draft.pcp_appointment_date, pcp_appointment_time: draft.pcp_appointment_time,
      current_pcp_name: draft.current_pcp_name,
    }).catch(err => console.error("PCP alert failed:", err));
  } else if (draft?.pcp_choice === PCP_STATUS_MEDICARE) {
    // No alert for Medicare. Close a stale bypass alert if one is open.
    await resolveOverrideAlertsForMedicare(client, residentId, "PCP status set to Medicare - No PCP required via activation wizard");
  } else if (draft?.pcp_choice === "unknown") {
    // existing_resident_import path with no known PCP — raise pcp_unknown_at_import.
    try {
      await client.entities.SystemAlert.create({
        alert_domain: 'compliance',
        alert_type: 'pcp_unknown_at_import',
        severity: 'warning',
        assigned_role: 'resident_services_coordinator',
        notify_roles: ['resident_services_coordinator'],
        resident_id: residentId,
        triggered_at: new Date().toISOString(),
        triggered_by_action: 'activation_wizard',
        context_key: `pcp_unknown_${residentId}`,
        title: `PCP status unknown — ${resName}`,
        description: 'Resident imported without PCP status determined. Investigate and update.',
        action_url: `/residents/${residentId}?tab=transportation`,
        escalation_status: 'none',
      });
    } catch (err) {
      console.warn("[ActivationWizard] pcp_unknown_at_import create failed (non-blocking):", err);
    }
  }
}

// ─── Edit Primary Care Physician dialog ──────────────────────────────────────

/** Resident fields the Edit PCP dialog writes. */
export async function dialogPcpUpdates(client, resident, pcpForm) {
  let updates = { pcp_status: pcpForm.pcp_status };
  // pcp_address ships in migration 20261013193728. Only write it once the
  // column exists (select * returns the key), so a save never fails before
  // the migration is live.
  const hasAddressColumn = hasAddress(resident);
  if (pcpForm.pcp_status === "cheema") {
    updates.cheema_pcp = true;
    updates.cheema_appt_date = pcpForm.cheema_appt_date || null;
    updates.cheema_appt_time = pcpForm.cheema_appt_time || null;
    if (hasAddressColumn) updates.pcp_address = pcpForm.pcp_address?.trim() || null;
  } else if (pcpForm.pcp_status === "existing") {
    updates.cheema_pcp = false;
    updates.current_pcp_name = pcpForm.current_pcp_name || null;
    updates.current_pcp_phone = pcpForm.current_pcp_phone || null;
    if (hasAddressColumn) updates.pcp_address = pcpForm.pcp_address?.trim() || null;
    updates.pcp_appointment_date = pcpForm.pcp_appointment_date || null;
    updates.pcp_appointment_time = pcpForm.pcp_appointment_time || null;
  } else if (pcpForm.pcp_status === "override") {
    updates.cheema_pcp = false;
    updates.pcp_override_reason = pcpForm.pcp_override_reason || null;
    updates.pcp_override_reason_category = pcpForm.pcp_override_reason_category || null;
    updates.pcp_override_expires_at = pcpForm.pcp_override_expires_at || null;
    // Audit attribution — previously missing from this code path.
    let userEmail = "staff";
    try {
      const u = await client.auth.me();
      userEmail = u?.email || u?.full_name || "staff";
    } catch { /* ignore */ }
    updates.pcp_override_by = userEmail;
    updates.pcp_override_date = new Date().toISOString();
    updates.pcp_override_resolved_at = null;
  } else if (pcpForm.pcp_status === PCP_STATUS_MEDICARE) {
    // Chosen doctor is optional; no appointment, bypass or alert fields.
    updates = medicarePcpUpdates(pcpForm, { hasAddressColumn, hasNotesColumn: hasNotes(resident) });
  }
  return updates;
}

/** The dialog's whole save: resident update, then the alert resolve passes. */
export async function saveDialogPcp(client, resident, pcpForm, saveResident = null) {
  const updates = await dialogPcpUpdates(client, resident, pcpForm);
  if (saveResident) await saveResident(updates);
  else await client.entities.Resident.update(resident.id, updates);

  // Medicare needs no PCP, so an open bypass alert no longer applies.
  if (pcpForm.pcp_status === PCP_STATUS_MEDICARE) {
    await resolveOverrideAlertsForMedicare(client, resident.id, "PCP status changed to Medicare - No PCP required via Edit PCP dialog");
  }

  // If the resident is moving OFF "unknown" (i.e. status now set to anything
  // other than null/unknown), resolve any open pcp_unknown_at_import alert
  // for them. Wrapped per-record so a resolve failure cannot block the save.
  try {
    if (pcpForm.pcp_status && pcpForm.pcp_status !== "unknown") {
      const ck = `pcp_unknown_${resident.id}`;
      const openRows = await client.entities.SystemAlert
        .filter({ context_key: ck, resolved_at: null })
        .catch(() => []);
      for (const a of openRows || []) {
        try {
          await client.entities.SystemAlert.update(a.id, {
            resolved_at: new Date().toISOString(),
            resolved_by: 'pcp_status_set',
            resolved_notes: 'PCP status determined via Edit PCP dialog',
          });
        } catch (e) {
          console.warn("[PCPSection] resolve pcp_unknown_at_import failed:", e?.message);
        }
      }
    }
  } catch (err) {
    console.warn("[PCPSection] pcp_unknown_at_import resolve pass failed (non-blocking):", err);
  }
}
