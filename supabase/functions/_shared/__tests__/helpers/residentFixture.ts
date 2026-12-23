// Two homes (A, B) and five residents, as the assistant's tools read them (assignment -> bed -> room -> facility).
export const HOME_A = "aaaaaaaa-0000-4000-8000-00000000000a";
export const HOME_B = "bbbbbbbb-0000-4000-8000-00000000000b";
export const R = {
  AVERY: "11111111-1111-4111-8111-111111111111", // active, lives at A
  BOB: "22222222-2222-4222-8222-222222222222", // active, lives at B
  CY:  "33333333-3333-4333-8333-333333333333", // discharged, last lived at A
  DI:  "44444444-4444-4444-8444-444444444444", // active, no assignment at all
  EVE: "55555555-5555-4555-8555-555555555555", // active, lived at A (ended), NOW lives at B
};
const res = (id: string, first: string, status: string, fac: string | null = null) => ({
  id, first_name: first, last_name: "Testwood", status, placement_type: "standard", move_in_date: "2026-01-01", discharge_date: null,
  assigned_facility_id: fac, llc_id: "LLC-0001", is_soft_deleted: false,
});
export const FIXTURE_ROWS: Record<string, any[]> = {
  resident: [res(R.AVERY, "Avery", "active", HOME_A), res(R.BOB, "Bob", "active", HOME_B), res(R.CY, "Cy", "discharged", HOME_A), res(R.DI, "Di", "active"), res(R.EVE, "Eve", "active", HOME_B)],
  facility: [{ id: HOME_A, name: "Home A" }, { id: HOME_B, name: "Home B" }],
  room: [{ id: "rA", facility_id: HOME_A }, { id: "rB", facility_id: HOME_B }],
  bed: [{ id: "bA1", room_id: "rA" }, { id: "bA2", room_id: "rA" }, { id: "bB1", room_id: "rB" }, { id: "bB2", room_id: "rB" }],
  assignment: [
    { id: "a1", resident_id: R.AVERY, bed_id: "bA1", status: "active", start_date: "2026-01-01", end_date: null },
    { id: "a2", resident_id: R.BOB, bed_id: "bB1", status: "active", start_date: "2026-01-01", end_date: null },
    { id: "a3", resident_id: R.CY, bed_id: "bA2", status: "completed", start_date: "2025-01-01", end_date: "2026-02-01" },
    { id: "a4", resident_id: R.EVE, bed_id: "bA2", status: "completed", start_date: "2025-01-01", end_date: "2025-12-01" },
    { id: "a5", resident_id: R.EVE, bed_id: "bB2", status: "active", start_date: "2025-12-01", end_date: null },
  ],
  billing_profile: [
    { id: "bp-avery", resident_id: R.AVERY, payer_alias_id: "pa1", rate_amount: 7777.77, is_primary: true, billing_active: true, recurring_enabled: true, billing_setup_complete: true, hold_services: false, next_invoice_date: "2026-12-01", is_soft_deleted: false },
    { id: "bp-bob", resident_id: R.BOB, payer_alias_id: "pa1", rate_amount: 9999.99, is_primary: true, billing_active: true, recurring_enabled: true, billing_setup_complete: true, hold_services: false, next_invoice_date: "2026-12-01", is_soft_deleted: false },
  ],
  payer_alias: [{ id: "pa1", canonical: "private_pay", category: "private", billing_type: "calendar_based" }],
  accounting_invoice: [
    { resident_id: R.AVERY, number: "INV-AVERY", date: "2026-11-01", total: 100, balance: 40, amount_paid: 60, status: "open", invoice_type: "monthly", delivery_status: "sent", is_soft_deleted: false },
    { resident_id: R.BOB, number: "INV-BOB", date: "2026-11-01", total: 200, balance: 200, amount_paid: 0, status: "open", invoice_type: "monthly", delivery_status: "sent", is_soft_deleted: false },
  ],
  ai_knowledge: [], v_active_resident_holds: [],
};
