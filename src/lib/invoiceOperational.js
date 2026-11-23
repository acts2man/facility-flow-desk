// Invoice reads for /system-health -- the pure rules.
//
// Owner decision 2026-11-23: IT personnel should see invoice processing
// status, delivery errors, scheduling information and technical diagnostics,
// but not financial amounts by default.
//
// /system-health is reached by it_department and by the four unrestricted
// seats (executive_director, office_manager, compliance_manager, app_manager).
// Its three invoice widgets read accounting_invoice directly, so `select *`
// shipped all 70 columns -- every amount, the free-text reasons, the invoice
// PDF url and the Stripe payment url -- to an IT browser.
//
// They now read public.accounting_invoice_operational (migration
// 20261123041500), which carries the delivery and processing diagnostics and
// nothing else. `total` is gated IN THE DATABASE
// (`case when can_read_billing_data() then total end`), so a finance seat
// still gets the figure from the same view and IT gets NULL. There is no
// client-side role branch, and a hand-rolled API request gets the same answer.
//
// Keys are NESTED under the keys the widgets already used, so every existing
// invalidate-by-prefix after an invoice save still refreshes them -- the same
// convention vacancyTrackerData.js documents.

export const QUEUED_INVOICES_KEY = ["queued-invoices", "operational"];
export const PORTAL_ERROR_INVOICES_KEY = ["portal-error-invoices", "operational"];

// The view's columns. A test holds this list and the migration to one
// contract, so a sensitive column cannot reach the view unnoticed.
export const INVOICE_OPERATIONAL_FIELDS = [
  "id",
  "resident_id",
  "facility_id",
  "number",
  "status",
  "invoice_type",
  "delivery_status",
  "delivery_method",
  "delivery_email",
  "scheduled_send_at",
  "delivered_at",
  "delivered_by",
  "delivery_attempts",
  "last_delivery_error",
  "last_delivery_attempted_at",
  "resend_id",
  "portal_alert_sent",
  "portal_alert_sent_at",
  "stripe_payment_status",
  "is_soft_deleted",
  "created_at",
  "updated_at",
  // NULL unless the viewer passes can_read_billing_data(); see the migration.
  "total",
];

// Columns deliberately kept OUT of the view. Each would hand back an amount
// or more: pdf_url renders every figure, stripe_payment_url is a live payment
// link, and the free-text reasons routinely quote amounts.
export const INVOICE_WITHHELD_FIELDS = [
  "subtotal",
  "tax",
  "balance",
  "amount_paid",
  "credits_applied",
  "write_offs_applied",
  "stripe_link_amount",
  "pdf_url",
  "stripe_payment_url",
  "notes",
  "void_reason",
  "credit_reason",
  "collections_hold_reason",
  "correction_note",
  "soft_deleted_reason",
  "legacy_import_notes",
];
