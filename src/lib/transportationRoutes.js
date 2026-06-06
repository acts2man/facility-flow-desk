// PCS (Physician Certification Statement) submission routes for MotiveCare
// non-emergency medical transport, keyed by managed-care plan.
//
// READ-ONLY REFERENCE — this module is display-only. There is NO automated
// send in this phase; the Transportation tab surfaces these values so staff
// can submit manually (email / fax) and copy the exact strings verbatim.
//
// The Anthem priority-email subject and the mandatory CC are intentionally
// stored as exact constants so they cannot be accidentally reworded in the
// UI. Do not "clean up" the double colon in the subject — it is exact.

export const PCS_ROUTES = {
  anthem: {
    priority: {
      method: "email",
      to: "CAExceptions@modivcare.com",
      subject: "ATTN:: UTILIZATION REVIEW",
      cc: "residentservices@inbox.sacseniorcarecrm.com",
      attn: "Utilization Review",
      note: "Email = priority processing",
    },
    no_rush: {
      method: "fax",
      fax: "877-457-3352",
      attn: "Utilization Review",
      sla: "~5 business days",
    },
  },
  health_net: {
    default: {
      method: "fax",
      fax: "833-701-0051",
      unit: "Care Ride Unit",
    },
  },
};

// Human-readable label for a plan code.
export const PCS_PLAN_LABELS = {
  anthem: "Anthem Blue Cross (Medi-Cal)",
  health_net: "Health Net (Medi-Cal)",
};
