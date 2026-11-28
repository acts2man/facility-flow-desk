import React from "react";
import { Paperclip } from "lucide-react";
import StorageLink from "@/components/ui/StorageLink";
import { useCanReadBillingDocuments, openableAttachmentUrls } from "@/hooks/useCanReadBillingDocuments";

/**
 * The little paperclip + count beside a payment row in Billing Activity. A click opens the FIRST stored attachment
 * (signed at click time by StorageLink; the stored link is the fallback if signing fails). A login that may not read
 * billing-documents gets nothing at all, so there is no paperclip that leads nowhere.
 */
export default function PaymentPaperclip({ urls }) {
  const canRead = useCanReadBillingDocuments();
  const all = Array.isArray(urls) ? urls : [];
  const shown = openableAttachmentUrls(all, canRead);
  if (shown.length === 0) return null;
  return (
    <StorageLink
      value={shown[0]}
      title={`${all.length} attachment(s)`}
      className="shrink-0 inline-flex items-center gap-1 text-blue-600 hover:text-blue-800"
      onClick={(e) => e.stopPropagation()}
    >
      <Paperclip className="w-3.5 h-3.5" />
      <span className="text-xs font-medium">({all.length})</span>
    </StorageLink>
  );
}
