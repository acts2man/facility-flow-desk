import React, { useState } from "react";
import { Eye, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { signedProofUrl } from "@/lib/weeklyInsuranceCheckApi";
import { explainCheckError, SIGNED_URL_SECONDS } from "@/lib/weeklyInsuranceCheck";

/**
 * "View screenshot": asks for a signed URL only when clicked (the bucket is
 * private; nothing is public) and shows the image in a dialog. The link
 * expires after SIGNED_URL_SECONDS; reopening asks for a fresh one.
 */
export default function ProofViewer({ path, title = "Screenshot", size = "sm" }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const show = async () => {
    setOpen(true);
    setUrl(null);
    setError(null);
    setLoading(true);
    try {
      setUrl(await signedProofUrl(path));
    } catch (e) {
      setError(explainCheckError(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Button type="button" size={size} variant="outline" onClick={show} disabled={!path}>
        <Eye className="w-4 h-4 mr-1" /> View screenshot
      </Button>
      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setUrl(null); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
          {loading && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading...</div>}
          {error && <p className="text-sm text-red-600">{error}</p>}
          {url && (
            <div className="space-y-2">
              <img src={url} alt={title} className="max-h-[70vh] w-full rounded border object-contain" />
              <p className="text-xs text-muted-foreground">
                This private link expires in {Math.round(SIGNED_URL_SECONDS / 60)} minutes.
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
