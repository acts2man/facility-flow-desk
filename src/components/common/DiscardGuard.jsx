import React from "react";
import { useCallback, useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// A dialog or sheet that holds typed text must not vanish because of a stray tap outside it or an Escape key
// (tablets count as desktop, so this applies at every screen width). It closes only with its X or its Cancel button,
// and if something was typed it first asks "Discard?".
//
// Usage:
//   const guard = useDiscardGuard({ dirty, onDiscard: () => { clearDraft(); onOpenChange(false); } });
//   <Dialog open={open} onOpenChange={(o) => { if (!o) guard.requestClose(); }}>
//     <DialogContent {...BLOCK_OUTSIDE_CLOSE}> ... <Button onClick={guard.requestClose}>Cancel</Button> ... </DialogContent>
//   </Dialog>
//   {guard.prompt}
export const BLOCK_OUTSIDE_CLOSE = {
  onPointerDownOutside: (e) => e.preventDefault(),
  onInteractOutside: (e) => e.preventDefault(),
  onEscapeKeyDown: (e) => e.preventDefault(),
};

export function useDiscardGuard({ dirty, onDiscard, title = "Discard?", body = "What you typed will be thrown away." }) {
  const [asking, setAsking] = useState(false);
  const requestClose = useCallback(() => {
    if (dirty) setAsking(true);
    else onDiscard();
  }, [dirty, onDiscard]);
  const prompt = (
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setAsking(false); onDiscard(); }}>Discard</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { requestClose, prompt, asking };
}
