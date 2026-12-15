// Plain-language summary of the final invoice a transfer produced, for the Transfer dialog.
//
// `final_invoice` is whatever generate_transfer_final_invoice returned, passed through
// transfer_resident. Three things matter to the person on the screen:
//   1. an invoice was created            -> say so
//   2. the invoice was NOT created because those days are already on another invoice
//      (invoices_overlap_skipped > 0)     -> show the database's own sentence, as a warning
//   3. the database could not make it at all (success === false, or an error) -> warning,
//      not the old "processed" wording, which hid the failure
//
// Pure function; no imports, so it can be tested without the browser client.

export function describeFinalInvoice(fi) {
  if (!fi || typeof fi !== "object") return null;

  if (fi.success === false || fi.error) {
    return {
      level: "warning",
      text: `The final invoice at the old facility could not be created${fi.error ? ` (${fi.error})` : ""}. The transfer itself was saved. Ask accounting to check this resident's billing.`,
    };
  }

  const overlapSkipped = Number(fi.invoices_overlap_skipped || 0);
  const generated = Number(fi.invoices_generated || 0);
  const skipped = Number(fi.invoices_skipped ?? 0);

  if (overlapSkipped > 0) {
    const created = generated > 0 ? ` ${generated} other final invoice(s) were created.` : "";
    return {
      level: "warning",
      text: `${fi.message || "A final invoice was NOT created because those days are already invoiced. Accounting has been alerted."}${created}`,
    };
  }

  if (fi.invoice_number) {
    return { level: "info", text: `Final invoice #${fi.invoice_number} created at the old facility.` };
  }
  if (fi.invoices_generated != null) {
    return { level: "info", text: `${generated} final invoice(s) generated, ${skipped} skipped.` };
  }
  return { level: "info", text: "Final invoice processed at the old facility." };
}
