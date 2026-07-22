-- invoice_delivery_log — append-only ledger of every Resend send attempt
-- ─────────────────────────────────────────────────────────────────────────────
-- The send-invoices edge function overwrites accounting_invoice.resend_id on
-- every send, so that column can only ever show the LAST Resend id. When a
-- payer reports "I got this invoice three times", resend_id cannot prove how
-- many emails actually went out. This table is that proof: one row per Resend
-- API call (success OR failure), never updated, never deleted.
--
-- Written exclusively by the service-role client inside the send-invoices edge
-- function. RLS is enabled with NO policies so anon/authenticated clients cannot
-- read or write it; the service role bypasses RLS.

CREATE TABLE IF NOT EXISTS public.invoice_delivery_log (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id     uuid REFERENCES public.accounting_invoice(id),
  invoice_number text,
  resend_id      text,
  recipients     text[],
  sandbox        boolean,
  forced_real    boolean,
  sent_at        timestamptz DEFAULT now(),
  error          text
);

CREATE INDEX IF NOT EXISTS idx_invoice_delivery_log_invoice
  ON public.invoice_delivery_log USING btree (invoice_id);

CREATE INDEX IF NOT EXISTS idx_invoice_delivery_log_sent_at
  ON public.invoice_delivery_log USING btree (sent_at);

ALTER TABLE public.invoice_delivery_log ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.invoice_delivery_log IS
  'Append-only ledger of every Resend send attempt from the send-invoices edge function (one row per Resend API call, success or failure). The only durable record of how many emails a payer actually received, since accounting_invoice.resend_id is overwritten each send. Service-role only (RLS on, no policies).';
