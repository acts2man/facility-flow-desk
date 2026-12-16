// PCP status values (resident.pcp_status, plain text, no CHECK constraint) and
// the pure helpers shared by the activation wizard and the Edit PCP dialog.
//
// "medicare_no_pcp" — Medicare plans do not assign or require a PCP. The
// resident may optionally record a doctor they chose (and change it any time).
// That doctor reuses the existing columns current_pcp_name / current_pcp_phone /
// pcp_address. No appointment date and no bypass fields. Choosing it raises no
// alert: the wizard never calls fire_pcp_alert for it (that function's else
// branch WOULD raise an appointment alert for any non-bypass value), and
// sync_motivecare_prep_alerts reads dates only for cheema/existing. It does NOT
// stop the weekly insurance check's PCP tasks, which come from the checker's
// answer; resident_has_crm_pcp() is false for this status (owner decision
// pending), so such a pcp_followup cannot be closed with Mark done.

export const PCP_STATUS_MEDICARE = "medicare_no_pcp";

export const PCP_STATUS_LABELS = {
  cheema: "Cheema PCP",
  existing: "Existing PCP",
  override: "Bypass (no appointment)",
  unknown: "Unknown — to investigate",
  [PCP_STATUS_MEDICARE]: "Medicare - No PCP required",
};

export const MEDICARE_PCP_NOTE =
  "Medicare plans do not require a PCP. Choosing this creates no PCP appointment alert or bypass review.";

const clean = (v) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s || null;
};

/**
 * Resident fields written when the status is medicare_no_pcp. The chosen doctor
 * is optional: blank inputs save as NULL, so a Medicare resident can be saved
 * with no doctor. Address is written only when the column exists.
 */
export function medicarePcpUpdates(form, { hasAddressColumn = true, hasNotesColumn = false } = {}) {
  const updates = {
    pcp_status: PCP_STATUS_MEDICARE,
    cheema_pcp: false,
    current_pcp_name: clean(form?.current_pcp_name),
    current_pcp_phone: clean(form?.current_pcp_phone),
  };
  if (hasAddressColumn) updates.pcp_address = clean(form?.pcp_address);
  // Optional note; written only once the pcp_notes column exists.
  if (hasNotesColumn) updates.pcp_notes = clean(form?.pcp_notes);
  return updates;
}

/** The trimmed Medicare PCP note, or null when blank. */
export function medicarePcpNote(resident) {
  return clean(resident?.pcp_notes);
}

/** The chosen doctor on a Medicare resident, or null when none was entered. */
export function medicareChosenDoctor(resident) {
  const name = clean(resident?.current_pcp_name);
  const phone = clean(resident?.current_pcp_phone);
  const address = clean(resident?.pcp_address);
  if (!name && !phone && !address) return null;
  return { name, phone, address };
}

/**
 * Close any open pcp_override alert (context_key pcp_override_<id>, raised by
 * fire_pcp_alert) for a resident moved to medicare_no_pcp. Only called for the
 * new status; other status changes keep today's behaviour. Never throws, so a
 * failure cannot block the save.
 */
export async function resolveOverrideAlertsForMedicare(client, residentId, notes) {
  try {
    const open = await client.entities.SystemAlert
      .filter({ context_key: `pcp_override_${residentId}`, resolved_at: null })
      .catch(() => []);
    for (const a of open || []) {
      try {
        await client.entities.SystemAlert.update(a.id, {
          resolved_at: new Date().toISOString(),
          resolved_by: "pcp_status_set",
          resolved_notes: notes || "PCP status changed to Medicare - No PCP required",
        });
      } catch (e) {
        console.warn("[pcpStatus] resolve pcp_override failed:", e?.message);
      }
    }
  } catch (err) {
    console.warn("[pcpStatus] pcp_override resolve pass failed (non-blocking):", err);
  }
}
