// "Confirmed error" dialog for a possible correction (Operations only).
//
// Opens on an OPEN report. Operations edits the pre-filled "Correction needed"
// wording, picks who fixes it, a due date and a priority, and optionally ticks
// which of the report's attachments to copy across (all UNTICKED to start).
// Confirm calls confirm_possible_correction (src/lib/possibleCorrection.js).
//
// The header shows who reported it and who made the error — for Operations
// only; neither is copied into the task text, and the pre-fill never reads
// them. The caller renders this component only when canCloseErrorFound().
import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  CORRECTION_NEEDED_LABEL,
  NAMES_IN_TEXT_HINT,
  correctionPrefill,
  fixerRiskWarning,
} from "@/lib/possibleCorrection";
import { todayLA } from "@/lib/dateLA";

export default function ConfirmCorrectionDialog({
  open,
  onOpenChange,
  report,
  users = [],
  nameFor,
  rolesFor,
  userLabel,
  reporterName,
  madeByName,
  busy = false,
  onConfirm,
}) {
  const prefill = useMemo(() => correctionPrefill(report), [report?.id]);
  const [title, setTitle] = useState(prefill.title);
  const [description, setDescription] = useState(prefill.description);
  const [doneWhen, setDoneWhen] = useState(prefill.acceptance);
  const [fixerId, setFixerId] = useState("");
  const [dueDate, setDueDate] = useState(todayLA());
  const [priority, setPriority] = useState("normal");
  const [ticked, setTicked] = useState({}); // index → true; every file starts UNTICKED
  const submitting = useRef(false);

  useEffect(() => {
    setTitle(prefill.title);
    setDescription(prefill.description);
    setDoneWhen(prefill.acceptance);
    setFixerId("");
    setDueDate(todayLA());
    setPriority("normal");
    setTicked({});
    submitting.current = false;
  }, [report?.id, prefill]);

  // Release the double-click guard once the call finishes (success or error).
  useEffect(() => {
    if (!busy) submitting.current = false;
  }, [busy]);

  const files = Array.isArray(report?.attachments) ? report.attachments : [];
  const fixer = users.find((u) => u.id === fixerId) || null;
  const warning = fixer
    ? fixerRiskWarning({
        fixerId,
        reporterId: report?.assigned_to || null,
        fixerRoles: rolesFor ? rolesFor(fixer) : [],
        fixerPlatformRole: fixer.role || null,
      })
    : null;
  const ready = title.trim() && doneWhen.trim() && fixerId && dueDate;

  const submit = () => {
    if (!ready || busy || submitting.current) return;
    submitting.current = true;
    onConfirm?.({
      report,
      title: title.trim(),
      description: description.trim(),
      doneWhen: doneWhen.trim(),
      fixerId,
      dueDate,
      priority,
      selected: files.filter((_, i) => ticked[i]),
    });
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!busy) onOpenChange?.(v); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Confirmed error — create the correction task</DialogTitle>
        </DialogHeader>

        {/* Operations only. Not copied into the task text. */}
        <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs space-y-0.5" data-testid="correction-dialog-header">
          <p><span className="font-medium">Report:</span> {report?.title}</p>
          <p><span className="font-medium">Reported by:</span> {reporterName || "Unknown"}</p>
          <p><span className="font-medium">Made by:</span> {madeByName || "Not specified"}</p>
          <p className="text-muted-foreground">Shown to Operations only. None of this is copied into the task.</p>
        </div>

        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
          {NAMES_IN_TEXT_HINT}
        </p>

        <div className="space-y-3">
          <div>
            <Label>{CORRECTION_NEEDED_LABEL} <span className="text-red-500">*</span></Label>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div>
            <Label>Description</Label>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} />
          </div>
          <div>
            <Label>Done when <span className="text-red-500">*</span></Label>
            <Textarea value={doneWhen} onChange={(e) => setDoneWhen(e.target.value)} rows={2} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-1">
              <Label>Who fixes it <span className="text-red-500">*</span></Label>
              <Select value={fixerId || "__none__"} onValueChange={(v) => setFixerId(v === "__none__" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="Pick a person" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Pick a person</SelectItem>
                  {users.map((u) => (
                    <SelectItem key={u.id} value={u.id}>{userLabel ? userLabel(u) : nameFor?.(u.id)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Due date <span className="text-red-500">*</span></Label>
              <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </div>
            <div>
              <Label>Priority</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">Low</SelectItem>
                  <SelectItem value="normal">Normal</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {warning && (
            <p
              role="alert"
              data-testid="correction-fixer-warning"
              className="flex items-start gap-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2"
            >
              <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" /> {warning}
            </p>
          )}

          {files.length > 0 && (
            <div>
              <Label>Attachments from the report</Label>
              <p className="text-xs text-muted-foreground mb-1">
                Tick a file to send a copy to the fixer. Copies are renamed &ldquo;Attachment 1&rdquo;, &ldquo;Attachment 2&rdquo; … and
                carry no uploader. A file&rsquo;s contents are not changed, so a name inside a screenshot is still visible.
              </p>
              <div className="space-y-1">
                {files.map((f, i) => (
                  <label key={i} className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      className="w-4 h-4"
                      checked={!!ticked[i]}
                      disabled={busy}
                      onChange={(e) => setTicked((t) => ({ ...t, [i]: e.target.checked }))}
                    />
                    <Paperclip className="w-3 h-3 text-muted-foreground" /> {f.name || "attachment"}
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange?.(false)}>Cancel</Button>
          <Button disabled={!ready || busy} onClick={submit} className="bg-emerald-600 hover:bg-emerald-700">
            {busy ? "Creating…" : "Confirm and create task"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
