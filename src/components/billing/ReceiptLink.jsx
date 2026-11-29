import React from "react";
import StorageLink from "@/components/ui/StorageLink";
import { useCanOpenStoredFile } from "@/hooks/useCanOpenStoredFile";

/**
 * "View Receipt" link for one stored receipt (bank_transaction.receipt_url / receipt_pending.receipt_url, billing-documents
 * bucket). A StorageLink, so it is signed at click time and falls back to the stored link if signing fails.
 *
 * A login that may not read billing-documents (src/lib/storageReadAccess.js) gets `fallback` instead of the link (default:
 * nothing). Callers that sit inside a badge or a table cell pass a plain-text fallback such as "Receipt on file", so the
 * badge is not left empty and the person still knows a receipt exists. The value is checked, not the bucket, so an old
 * external receipt link keeps its link for everyone.
 */
export default function ReceiptLink({ url, className, children, fallback = null }) {
  const canOpen = useCanOpenStoredFile(url);
  if (!url) return null;
  if (!canOpen) return fallback;
  return (
    <StorageLink value={url} className={className}>
      {children}
    </StorageLink>
  );
}
