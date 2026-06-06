/**
 * ============================================================
 * CAREHOME CRM — SOURCE OF TRUTH MAP
 * ============================================================
 * This file is the canonical reference for every major business
 * concept in the system. Any new feature, query, component, or
 * automation MUST consult this map before adding logic.
 *
 * Last reviewed: 2026-04-01
 * ============================================================
 */

export const SOURCE_OF_TRUTH = {

  RESIDENT_IDENTITY: {
    concept: "Who the person is",
    authoritative_table: "Resident",
    stores: [
      "first_name", "last_name", "date_of_birth", "gender",
      "responsible_party_name", "responsible_party_phone",
      "primary_diagnosis", "health_summary",
      "lead_source", "assigned_agent", "sms_opt_in", "photo_url",
      "status (lifecycle: new → active → discharged → deceased etc.)",
    ],
    does_NOT_store: [
      "current bed or room — derived from Assignment",
      "current facility — derived from Assignment",
      "placement status — derived from Assignment",
    ],
    derived_fields: {
      placement_status: "ACTIVE Assignment exists → placed; else unplaced",
      current_facility: "Assignment → Bed → Room → Facility",
      current_bed: "Active Assignment.bed_id",
    },
    dependent_modules: [
      "Roster", "ResidentDetail", "Dashboard (active residents count)",
      "Assessments", "BillingProfile", "WrapPacket",
    ],
  },

  PLACEMENT: {
    concept: "Where a resident currently lives",
    authoritative_table: "Assignment",
    stores: [
      "resident_id", "bed_id", "start_date", "end_date", "status (active | reserved | hold | completed)",
    ],
    does_NOT_store: [
      "resident name — join to Resident",
      "facility name — join through Bed → Room → Facility",
    ],
    derived_fields: {
      is_placed: "Assignment with status=active exists for resident_id",
      current_location: "Assignment.bed_id → Bed.room_id → Room.facility_id → Facility.name",
    },
    rules: [
      "One resident may have only ONE active assignment at any time",
      "One bed may have only ONE active assignment at any time",
      "Roster must filter on Assignment.status = active",
      "Billing must NOT multiply roster rows — join billing separately",
    ],
    dependent_modules: [
      "Roster", "Dashboard (occupancy)", "ResidentDetail (placement section)",
      "FacilityDetail (occupancy bar)", "SystemHealth",
    ],
  },

  BED_OCCUPANCY: {
    concept: "Is a bed occupied?",
    authoritative_table: "Assignment (derived)",
    stores: [
      "Bed.status is a convenience field — NOT authoritative",
    ],
    derivation: "EXISTS active Assignment WHERE bed_id = bed.id",
    warning: "Never trust Bed.status alone. Always cross-check with Assignment.",
    dependent_modules: ["RoomDetail", "FacilityDetail", "Roster", "SystemHealth"],
  },

  ROOM_OCCUPANCY: {
    concept: "How many beds in a room are occupied",
    authoritative_table: "Assignment (derived)",
    derivation: "COUNT active Assignments WHERE Bed.room_id = room.id",
    dependent_modules: ["RoomDetail", "FacilityDetail"],
  },

  FACILITY_OCCUPANCY: {
    concept: "How many beds in a facility are occupied",
    authoritative_table: "Assignment (derived)",
    derivation: "COUNT active Assignments WHERE Bed → Room → facility_id = facility.id",
    dependent_modules: ["FacilityDetail", "Dashboard"],
  },

  BILLING: {
    concept: "How a resident is billed",
    authoritative_table: "BillingProfile",
    stores: [
      "resident_id", "billing_type", "payer_type", "rate", "recoup fields", "status",
    ],
    rules: [
      "Multiple billing profiles per resident are allowed",
      "Billing profiles MUST NOT affect roster row count",
      "Billing profiles MUST NOT control occupancy status",
      "Billing profiles MUST NOT control placement status",
      "Use primary billing profile (or aggregate) for display — never join 1-to-many into a roster",
    ],
    dependent_modules: ["BillingProfileSection", "Revenue", "Dashboard (alerts)"],
  },

  ASSESSMENTS: {
    concept: "Clinical evaluation history for a lead/resident",
    authoritative_table: "PreAssessment / InPersonAssessment / DementiaAssessment / MentalHealthAssessment / HeavyCareAssessment / MedicalAssessment / RCFEAssessment",
    stores: [
      "resident_id (maps to Lead.id during pipeline stage)",
      "status (draft | complete)", "completed_at", "completed_by", "all clinical fields",
    ],
    rules: [
      "Assessment status drives pipeline workflow — do not duplicate in Lead.status",
      "Lead.status transitions must always follow AssessmentSchedule completion",
      "Pre-assessment must complete before in-person assessment is unlocked",
    ],
    dependent_modules: ["LeadDetail", "Pipeline", "SupplementalAssessments", "WrapPacketChecklist"],
  },

  LEAD_PIPELINE: {
    concept: "Placement pipeline progress for a prospective resident",
    authoritative_table: "Lead (maps to Resident after conversion)",
    stores: [
      "status (new → pre_assess_scheduled → ... → placed | closed_lost)",
      "stage_entered_at", "assigned_agent", "care_level", "payer_type",
    ],
    rules: [
      "Pipeline status must never be duplicated in Resident after conversion",
      "SLA is calculated from stage_entered_at — always set this on status change",
      "Placement = Lead converted to Resident + Assignment created",
    ],
    dependent_modules: ["Pipeline", "LeadDetail", "BackfillPlans"],
  },

  LLC_ENTITY: {
    concept: "Legal entity that owns one or more facilities and bank accounts",
    authoritative_table: "LLC",
    stores: [
      "name", "ein", "llc_id (LLC-0001 etc.)", "status", "principal_address",
    ],
    rules: [
      "LLC.llc_id is the canonical LLC key — use this for cross-table joins, not LLC.id alone",
      "Facility.llc_id, BankAccount.llc_id, BankTransaction.llc_id, AccountingInvoice.llc_id must all reference a valid LLC",
      "Resident.llc_id is cascaded from assigned Facility.llc_id — never set manually",
    ],
    dependent_modules: [
      "BankAccounts", "ProfitabilityReport", "FinanceDashboard", "FinanceAlerts",
      "FinanceCollections", "RevenueLedger",
    ],
  },

  BANK_ACCOUNTS: {
    concept: "Registered bank accounts for each LLC",
    authoritative_table: "BankAccount",
    stores: [
      "account_name", "bank_name", "account_type", "llc_id", "facility_id", "current_balance", "status",
    ],
    rules: [
      "All BankTransactions must link to a BankAccount via bank_account_id",
      "BankAccount.llc_id is the primary LLC association for all transactions in that account",
      "Balance on BankAccount is a snapshot/convenience field — not derived from transactions",
    ],
    dependent_modules: ["BankAccounts", "FinanceDashboard", "ExpenseCoding", "TransactionReconciliation"],
  },

  BANK_TRANSACTIONS: {
    concept: "Individual financial transactions imported from bank statements",
    authoritative_table: "BankTransaction",
    stores: [
      "llc_id", "facility_id", "bank_account_id", "amount", "transaction_date",
      "description", "vendor_name", "status (pending_coding | coded | reconciled)",
      "receipt_url",
    ],
    rules: [
      "Transaction.llc_id must always match BankAccount.llc_id for the linked account",
      "Occupancy and placement status must NEVER be derived from transactions",
      "Expense coding assigns category/facility — it does not change the transaction's LLC",
    ],
    dependent_modules: ["ExpenseCoding", "FinanceDashboard", "FinanceAlerts", "TransactionReconciliation"],
  },

  REVENUE: {
    concept: "Billable revenue from residents",
    authoritative_table: "AccountingInvoice",
    stores: [
      "llc_id", "facility_id", "resident_id", "customer_id", "billing_profile_id",
      "total", "balance", "status (draft | open | paid | overdue | void | credit_memo)",
      "period_start", "period_end",
    ],
    rules: [
      "Invoice status is the authoritative AR status — do not duplicate in CollectionCase.status",
      "Payments reduce invoice.balance — never update manually without a corresponding AccountingPayment record",
      "Roster row count must not be affected by invoice count (avoid 1-to-many joins into resident lists)",
    ],
    dependent_modules: ["Revenue", "ProfitabilityReport", "FinanceAlerts", "FinanceCollections"],
  },

  COLLECTIONS: {
    concept: "Outstanding debt collection tracking per resident",
    authoritative_table: "CollectionCase + CollectionEffort",
    stores: [
      "CollectionCase: resident_id, llc_id, status, balance_due, aging_bucket, attempt_count",
      "CollectionEffort: collection_case_id, contact_date, contact_method, outcome, amount_collected",
    ],
    rules: [
      "CollectionCase does not control invoice status — it tracks collection activity only",
      "balance_due on CollectionCase should be updated when invoices are paid",
      "CollectionCase.status is separate from AccountingInvoice.status",
    ],
    dependent_modules: ["FinanceCollections", "FinanceAlerts", "CollectorPerformance"],
  },

  PLACEMENT_READINESS: {
    concept: "Are all pre-placement requirements met?",
    authoritative_table: "WrapPacket",
    // Match the canonical WRAP_PACKET_DOCS in src/lib/wrapPacket.js. The legacy
    // form_602/603/604_completed names were never wired to any writer.
    stores: [
      "lic_602_completed",
      "rate_justification_completed",
      "poi_charity_letter_completed",
      "mc_scorecard_completed",
      "discharge_paperwork_completed",
    ],
    rules: [
      "Readiness is derived from WrapPacket completions — do not store separately",
      "Move-in readiness badges must derive from WrapPacket, not from a manual flag",
    ],
    dependent_modules: ["WrapPacketChecklist", "LeadDetail", "ResidentDetail"],
  },

  ACTIVATION_SCORE: {
    concept: "How fully set up is a placed resident? Drives Pending Activation column and pending_activation alerts.",
    authoritative_table: "Resident.activation_score (computed by base44/_shared/computeActivationScore.ts)",
    stores: [
      "35 — active BillingProfile (billing_active=true AND recurring_enabled=true)",
      "25 — authorization valid (start set AND exp >= today; or non-applicable for non-auth payers)",
      "25 — wrap packet: non-applicable payers get full credit (same shape as auth). Applicable payers (MC Recup or MC Long-Term — canonical rule in src/lib/wrapPacket.js isMCWrapPacketResident) require resident.wrap_packet_submitted === true. The 5 doc checkboxes are a progress tracker only — submission is the operational signal that the wrap-packet alerts and auto-resolve also read.",
      "15 — billing contact present on any active profile",
    ],
    rules: [
      "Single canonical formula at base44/_shared/computeActivationScore.ts; 3 SYNCED copies must stay byte-identical",
      "Recomputed on wizard completion (Day-0) and on every sweepUnactivatedResidents run (6h)",
      "wrap_packet_submitted is set by two paths: (a) the in-CRM Submit button → submitWrapPacket function, (b) the 'Mark as Submitted (outside CRM)' acknowledgment button in src/components/billing/WrapPacketSection.jsx for packets sent directly. Both write the same flag.",
      "The 15-pt care_baseline (InPersonAssessment) component was REMOVED pending placement go-live — the in-person assessment is a pre-activation pipeline task, and placement is not yet live. The component returns when placement is enforced as a locked pre-activation gate.",
    ],
    dependent_modules: ["Pipeline", "PendingActivations", "sweepUnactivatedResidents", "backfillActivationScores", "ActivationWizard"],
  },
};

/**
 * UPDATE PROPAGATION RULES
 * When a primary record changes, these downstream effects must occur.
 */
export const PROPAGATION_RULES = {
  RESIDENT_UPDATED: [
    "Roster re-fetches (name/demographics change)",
    "ResidentDetail re-renders",
    "Duplicate check re-runs if first_name, last_name, or date_of_birth changed",
    "Assessment records still resolve via resident_id — no action needed",
    "Billing profiles still resolve via resident_id — no action needed",
  ],
  ASSIGNMENT_CREATED_OR_UPDATED: [
    "Bed occupancy display refreshes (derived from assignment)",
    "Room occupancy count refreshes",
    "Facility occupancy count refreshes",
    "Roster re-fetches",
    "Dashboard active residents count re-fetches",
    "Resident placement status refreshes (derived from assignment)",
    "ResidentDetail placement section re-renders",
  ],
  ASSIGNMENT_ENDED: [
    "All of the above for ASSIGNMENT_CREATED_OR_UPDATED",
    "Bed becomes available — verify no other active assignment for same bed",
    "Resident becomes unplaced unless a new assignment was created simultaneously",
  ],
  BILLING_UPDATED: [
    "BillingProfileSection re-renders",
    "Revenue page re-fetches",
    "Dashboard recoup alerts re-calculate",
    "Roster MUST NOT change — billing is not a placement signal",
    "Occupancy MUST NOT change",
  ],
  ASSESSMENT_COMPLETED: [
    "LeadDetail assessment timeline re-renders",
    "Pipeline card next-step action refreshes",
    "SLA timer recalculates from new stage_entered_at",
    "WrapPacket checklist may unlock next items",
  ],
  WRAP_PACKET_UPDATED: [
    "WrapPacketChecklist progress bar updates",
    "LeadDetail readiness status updates",
    "Move-in readiness badge updates",
  ],
};

/**
 * CANONICAL DERIVATION FUNCTIONS (JS reference implementations)
 * Use these patterns everywhere occupancy or placement status is needed.
 */

/** Is a resident currently placed? */
export function isResidentPlaced(residentId, assignments) {
  return assignments.some(a => a.resident_id === residentId && a.status === "active");
}

/** Is a bed currently occupied? */
export function isBedOccupied(bedId, assignments) {
  return assignments.some(a => a.bed_id === bedId && a.status === "active");
}

/** Count occupied beds in a room */
export function occupiedBedsInRoom(roomId, beds, assignments) {
  const bedIds = new Set(beds.filter(b => b.room_id === roomId).map(b => b.id));
  return assignments.filter(a => a.status === "active" && bedIds.has(a.bed_id)).length;
}

/** Count occupied beds in a facility */
export function occupiedBedsInFacility(facilityId, rooms, beds, assignments) {
  const roomIds = new Set(rooms.filter(r => r.facility_id === facilityId).map(r => r.id));
  const bedIds  = new Set(beds.filter(b => roomIds.has(b.room_id)).map(b => b.id));
  return assignments.filter(a => a.status === "active" && bedIds.has(a.bed_id)).length;
}

/**
 * Build a deduplicated roster from active assignments.
 * One row per resident. If somehow a resident has two active assignments,
 * pick the one with the latest start_date.
 */
export function buildRoster(assignments, residentMap, bedMap, roomMap, facilityMap) {
  const activeAssignments = assignments.filter(a => a.status === "active");
  const byResident = new Map();
  for (const a of activeAssignments) {
    const existing = byResident.get(a.resident_id);
    if (!existing || (a.start_date || "") > (existing.start_date || "")) {
      byResident.set(a.resident_id, a);
    }
  }
  return Array.from(byResident.values())
    .map(a => {
      const resident = residentMap[a.resident_id];
      const bed      = bedMap[a.bed_id];
      const room     = bed  ? roomMap[bed.room_id]        : null;
      const facility = room ? facilityMap[room.facility_id] : null;
      return { assignment: a, resident, bed, room, facility };
    })
    .filter(r => r.resident && r.bed && r.room && r.facility);
}