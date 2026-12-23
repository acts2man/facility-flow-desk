// "Do you want me to add this note to the resident's account?" Asked after a resident visit is saved (never automatic).
// Yes writes an ordinary resident note through the CRM's usual note path and links it to the activity, so the activity's
// Connected CRM records panel shows it and the resident page shows the visit.
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export default function ResidentNotePrompt({ open, residentName, text, onConfirm, onCancel }) {
  const [body, setBody] = useState(text || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { if (open) { setBody(text || ""); setBusy(false); setError(null); } }, [open, text]);

  const yes = async () => {
    if (!body.trim()) { setError("The note is empty."); return; }
    setBusy(true); setError(null);
    try { await onConfirm(body.trim()); } catch (e) { setError(e.message || "The note was not saved."); setBusy(false); }
  };

  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v && !busy) onCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Add this note to {residentName || "the resident"}&apos;s account?</AlertDialogTitle>
          <AlertDialogDescription>
            It goes on the resident&apos;s Notes as a care note. You can change the words first.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Textarea rows={3} value={body} maxLength={2000} onChange={(e) => setBody(e.target.value)} />
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        <AlertDialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>No thanks</Button>
          <Button onClick={yes} disabled={busy}>{busy && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Add note</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
