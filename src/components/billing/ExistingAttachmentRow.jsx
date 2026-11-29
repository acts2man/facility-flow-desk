import React from "react";
import { FileText, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import StorageLink from "@/components/ui/StorageLink";
import SignedImage from "@/components/ui/SignedImage";
import { useCanOpenStoredFile } from "@/hooks/useCanOpenStoredFile";

// Attachment thumbnails treat these extensions as displayable images; anything else (pdf, etc.) shows a generic file icon.
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)(\?|$)/i;

/**
 * One already-uploaded attachment in the Edit Payment dialog: a link (and a thumbnail for images) that opens the stored
 * file in a new tab, plus a remove button. The link is a StorageLink (signed at click, stored link as the fallback) and the
 * thumbnail a SignedImage. A login that may not read billing-documents sees the label only: no link, no image request.
 * The remove button is unchanged (it edits the payment row, not Storage).
 */
export default function ExistingAttachmentRow({ url, label, onRemove }) {
  const canOpen = useCanOpenStoredFile(url);
  return (
    <div className="flex items-center gap-2 p-2 bg-muted/40 rounded-md border text-xs">
      {canOpen ? (
        <StorageLink value={url} className="flex items-center gap-2 flex-1 min-w-0 text-blue-600 hover:text-blue-800 hover:underline">
          {IMAGE_EXT.test(url)
            ? <SignedImage src={url} alt="attachment" className="w-8 h-8 object-cover rounded border" />
            : <FileText className="w-6 h-6 text-muted-foreground shrink-0" />}
          <span className="truncate">{label}</span>
        </StorageLink>
      ) : (
        <span className="flex items-center gap-2 flex-1 min-w-0 text-muted-foreground">
          <FileText className="w-6 h-6 shrink-0" />
          <span className="truncate">{label}</span>
        </span>
      )}
      <Button type="button" variant="ghost" size="icon" className="h-5 w-5" onClick={onRemove} title="Remove attachment">
        <X className="w-2.5 h-2.5" />
      </Button>
    </div>
  );
}
