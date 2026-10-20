// invoicePayButton — decides whether an invoice email gets a "Pay Online" button
// and, if it does, which URL it points at. Used by send-invoices.
//
// THE RULE
// llc.hosted_checkout_enabled is the ONLY switch. True → the button points at
// our hosted pay page (/pay/<token>). Anything else (false, null, no LLC row,
// lookup error, token mint failure) → no button. There is NO fallback to a
// legacy buy.stripe.com Payment Link, and this module never calls Stripe.
//
// WHY THERE IS NO FALLBACK
// The legacy Payment Link rail used to run for every LLC without the flag. The
// flag was switched OFF for LLCs whose Stripe accounts Stripe closed (LLC-0001,
// 0002, 0005, 0006, 0010), so the fallback kept emailing those payers a Pay
// Online button to a closed account (e.g. LLC0001-INV-2026-0181, sent
// 2026-10-20). Turning the flag off has to mean "no online payment", so the
// email says nothing about paying online and nothing is created in Stripe.
//
// Fail closed: every failure path returns null, which the caller renders as
// "no button" and still sends the invoice.

export type IssuePayLinkToken = (supa: any, inv: any) => Promise<string | null>;

export async function resolveInvoicePayUrl(
  supa: any,
  inv: { llc_id?: string | null; number?: string | null },
  issueToken: IssuePayLinkToken,
  payPortalBase: string,
): Promise<string | null> {
  try {
    if (!inv?.llc_id) return null;
    const { data: llcRow, error } = await supa.from("llc")
      .select("hosted_checkout_enabled")
      .eq("llc_id", inv.llc_id)
      .maybeSingle();
    if (error || llcRow?.hosted_checkout_enabled !== true) return null;
    const token = await issueToken(supa, inv);
    return token ? `${payPortalBase}/pay/${token}` : null;
  } catch (err) {
    console.warn(`[send-invoices] pay button skipped (non-blocking) for ${inv?.number}: ${err}`);
    return null;
  }
}
