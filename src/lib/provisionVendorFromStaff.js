import { base44 } from "@/api/base44Client";
import { displayActor } from "@/lib/billingAudit";

/**
 * Provision a Vendor record from a Staff member ("Also add as Vendor" flow).
 *
 * Single source of truth for Staff -> Vendor provisioning. Used by both the
 * Staff form checkbox (StaffFormDialog) and the Staff detail "Create Vendor"
 * button (StaffDetail). The produced record is identical in shape to a
 * hand-created 1099 vendor: payee_type=1099_contractor, tax/address copied
 * from Staff, is_active=true, plus a VendorAuditLog row.
 *
 * Idempotent: if a Vendor already references this staff_id, the existing
 * vendor is returned and no duplicate is created.
 *
 * @param {object} staff - Staff entity record (must have an id).
 * @param {object} [opts]
 * @param {object} [opts.me] - Pre-fetched auth user (base44.auth.me()). Fetched if omitted.
 * @returns {Promise<{ vendor: object, created: boolean }>}
 */
export async function provisionVendorFromStaff(staff, { me } = {}) {
  if (!staff?.id) throw new Error("Staff record has no id");

  // Dedup guard — never create a second vendor for the same staff member.
  const existing = (await base44.entities.Vendor?.filter({ staff_id: staff.id }, "", 1)) ?? [];
  if (existing[0]) return { vendor: existing[0], created: false };

  const actor = me ?? (await base44.auth.me().catch(() => null));
  const displayName = (
    staff.full_name ||
    `${staff.first_name || ""} ${staff.last_name || ""}`.trim() ||
    staff.email ||
    ""
  ).trim();
  if (!displayName) throw new Error("Staff record has no name");

  const now = new Date().toISOString();
  const payload = {
    // `name` is NOT NULL on the vendor table with no default — must be set or
    // the insert is rejected. It mirrors the display name.
    name: displayName,
    payee_type: "1099_contractor",
    display_name: displayName,
    legal_name: staff.full_name || displayName,
    tax_id_encrypted: staff.tax_id_encrypted || undefined,
    tax_id_last4: staff.tax_id_last4 || undefined,
    tax_id_type: staff.tax_id_type || undefined,
    address_street: staff.address_street || undefined,
    address_city: staff.address_city || undefined,
    address_state: staff.address_state || undefined,
    address_zip: staff.address_zip || undefined,
    staff_id: staff.id,
    is_active: true,
    created_at: now,
    created_by_user_id: actor?.id || undefined,
  };

  const vendor = await base44.entities.Vendor.create(payload);

  try {
    await base44.entities.VendorAuditLog.create({
      vendor_id: vendor.id,
      change_type: "other",
      old_value: "",
      new_value: JSON.stringify({ display_name: displayName, payee_type: "1099_contractor", staff_id: staff.id }),
      changed_by: displayActor(actor),
      changed_at: now,
      notes: "Created from Staff (Also add as Vendor)",
    });
  } catch (err) {
    console.warn("VendorAuditLog write failed (non-fatal):", err.message);
  }

  return { vendor, created: true };
}
