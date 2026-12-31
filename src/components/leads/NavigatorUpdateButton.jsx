import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Mail } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { canAskNavigatorForUpdate, previewNavigatorUpdate, sendNavigatorUpdate } from "@/lib/mcNavigatorUpdateApi";
import { MAX_NOTE_CHARS, newSendId } from "@/lib/mcReferralSend";
import { mcLtTrackQueryKey } from "@/hooks/useMcLtTrack";

/**
 * "Ask Navigator for update" (owner, 2026-12-28): after the Wrap packet is submitted, emails the saved Navigator asking
 * for a case update and any documents still needed. The preview is the SERVER's answer; a real send counts as a
 * follow-up attempt, which closes the open MasterCare follow-up task.
 */
export default function NavigatorUpdateButton({ leadId, track }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [testMode, setTestMode] = useState(false);
  const [sendId, setSendId] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);

  if (!canAskNavigatorForUpdate(track)) return null;

  const loadPreview = async (nextNote = note, nextTest = testMode) => {
    setBusy("preview"); setError(null); setPreview(null);
    try {
      setPreview(await previewNavigatorUpdate({ leadId, note: nextNote, testMode: nextTest }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const openDialog = () => {
    setNote(""); setTestMode(false); setSendId(newSendId()); setOpen(true);
    loadPreview("", false);
  };

  const send = async () => {
    setBusy("send"); setError(null);
    try {
      const res = await sendNavigatorUpdate({ leadId, note, testMode, sendId });
      qc.invalidateQueries({ queryKey: mcLtTrackQueryKey(leadId) });
      toast({
        title: res.test_mode ? "Test email sent to you" : "Email sent to the Navigator",
        description: res.record_error || (res.test_mode ? "Nothing went to MasterCare." : "Logged as a follow-up on the card."),
      });
      setOpen(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const liveOff = preview && !preview.live_enabled && !testMode;

  return (
    <>
      <Button size="sm" variant="outline" onClick={openDialog}>
        <Mail className="mr-1.5 h-3.5 w-3.5" />Ask Navigator for update
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Ask the Navigator for an update</DialogTitle>
            <DialogDescription>
              Asks for a case update and whether any other documents are needed. Sending it logs a follow-up on the card.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-sm">
            <div>
              <Label htmlFor="nav-note">Add a note (optional)</Label>
              <Textarea
                id="nav-note" className="mt-1" rows={3} maxLength={MAX_NOTE_CHARS} value={note}
                onChange={(e) => setNote(e.target.value)} onBlur={() => loadPreview(note, testMode)}
              />
            </div>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox" checked={testMode}
                onChange={(e) => { setTestMode(e.target.checked); setSendId(newSendId()); loadPreview(note, e.target.checked); }}
              />
              Test: send it only to me
            </label>

            {busy === "preview" && <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Preparing the preview...</p>}
            {preview && (
              <div className="rounded-md border bg-muted/40 p-3 text-xs">
                <p><span className="font-semibold">To:</span> {preview.to.join(", ")}</p>
                {preview.cc.length > 0 && <p><span className="font-semibold">CC:</span> {preview.cc.join(", ")}</p>}
                <p><span className="font-semibold">Subject:</span> {preview.subject}</p>
                <pre className="mt-2 whitespace-pre-wrap font-sans">{preview.body}</pre>
              </div>
            )}
            {liveOff && (
              <p className="text-xs text-amber-700">
                Live sending to MasterCare is not switched on yet. Tick "Test" to send it to yourself.
              </p>
            )}
            {error && <p className="text-sm text-red-700">{error}</p>}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={send} disabled={!preview || busy !== null || liveOff}>
              {busy === "send" ? "Sending..." : testMode ? "Send test to me" : "Send to Navigator"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
