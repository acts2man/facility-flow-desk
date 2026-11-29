import React from "react";
import { Paperclip } from "lucide-react";
import StorageLink from "@/components/ui/StorageLink";
import { paymentAttachmentLabel } from "@/lib/paymentAttachmentLabel";
import { useCanReadBillingDocuments, openableAttachmentUrls } from "@/hooks/useCanReadBillingDocuments";

/**
 * The "Attachments:" block under a payment (or a split check) in Payment History: proof-of-payment links stored in
 * accounting_payment.attachment_urls (billing-documents bucket).
 *
 * Each link is a StorageLink, so it is signed at CLICK time (never at render) and falls back to the stored link if signing
 * fails. A login that may not read billing-documents (src/lib/storageReadAccess.js) gets no block at all rather than a
 * heading with nothing under it. `urls` keeps its stored order, so "Check image 2" still means the second stored link.
 */
export default function PaymentAttachmentLinks({ urls }) {
  const canRead = useCanReadBillingDocuments();
  const all = Array.isArray(urls) ? urls : [];
  const shown = openableAttachmentUrls(all, canRead);
  if (shown.length === 0) return null;
  return (
    <div className="mt-1.5">
      <p className="text-xs text-muted-foreground font-medium mb-1 flex items-center gap-1">
        <Paperclip className="w-3 h-3" /> Attachments:
      </p>
      <div className="flex flex-wrap gap-1.5">
        {all.map((url, i) => (
          <StorageLink
            key={i}
            value={url}
            className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 hover:underline bg-blue-50 border border-blue-200 rounded px-2 py-0.5"
          >
            <Paperclip className="w-3 h-3" />
            {paymentAttachmentLabel(i, all.length)}
          </StorageLink>
        ))}
      </div>
    </div>
  );
}
