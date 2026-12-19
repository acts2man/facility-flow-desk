import React, { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import SignedImage from "@/components/ui/SignedImage";

/**
 * A resident photo that opens larger when clicked or tapped.
 * Tap outside, press Escape or use the X to close. The small photo keeps the
 * caller's own className; the enlarged one is sized to the screen and allows
 * the browser's pinch zoom on phones.
 */
export default function ZoomablePhoto({ src, alt = "", className = "" }) {
  const [open, setOpen] = useState(false);
  if (!src) return null;
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        aria-label={alt ? `Enlarge photo of ${alt}` : "Enlarge photo"}
        className="rounded-full cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <SignedImage src={src} alt={alt} className={className} />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="max-w-3xl w-auto bg-black/90 border-0 p-2 max-md:max-h-[92dvh] max-md:rounded-2xl max-md:inset-x-2 max-md:bottom-2 max-md:w-auto"
          onPointerDownOutside={close}
          onInteractOutside={close}
          onEscapeKeyDown={close}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>{alt || "Photo"}</DialogTitle>
            <DialogDescription>Enlarged photo</DialogDescription>
          </DialogHeader>
          <SignedImage
            src={src}
            alt={alt}
            className="mx-auto max-h-[85dvh] max-w-full object-contain rounded-md"
            style={{ touchAction: "pinch-zoom" }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
