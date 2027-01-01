import React, { useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { Lock, Upload, Loader2 } from "lucide-react";
import EmptyState from "@/components/EmptyState";
import PinLockedDocActions from "@/components/security/PinLockedDocActions";
import { PIN_LENGTH } from "@/lib/pinPolicy";
import { uploadStaffSensitiveDoc, describePinError } from "@/lib/pinLockedDocsApi";

import { usePersonLabel } from "@/hooks/usePersonLabel";
// The W-9 and ACH Info tabs on the staff profile (see staffSensitiveDocTypes.js).
// First file on a tab: no PIN. After that: PIN to open, add another or delete.
// The page never receives a file name or a file link; the server hands out a
// 60-second link only after it checks the PIN.

const ACCEPT = ".pdf,.jpg,.jpeg,.png";

function fmtDate(iso) {
  if (!iso) return "";
  const normalized = iso.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + "Z";
  return new Date(normalized).toLocaleDateString("en-US", {
    timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric",
  });
}

/** Upload button for a locked tab. Existing files on the tab -> PIN dialog first. */
export function StaffLockedUpload({ staffId, docType, existingCount, onDone, disabled }) {
  const { toast } = useToast();
  const inputRef = useRef();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");

  const needsPin = existingCount > 0;

  // Resolves to null when saved, else the message to show.
  async function send(f, pinValue) {
    setBusy(true);
    setError("");
    try {
      const res = await uploadStaffSensitiveDoc(staffId, docType, f, pinValue);
      if (!res?.success) {
        const msg = describePinError(res);
        setError(msg);
        return msg;
      }
      toast({
        title: "Saved",
        description: res.first_save ? "From now on, opening this file needs your PIN." : undefined,
      });
      await onDone?.();
      return null;
    } catch (err) {
      const msg = err?.message || "Upload failed";
      setError(msg);
      return msg;
    } finally {
      setBusy(false);
    }
  }

  function closeDialog() { setOpen(false); setFile(null); setPin(""); setError(""); }

  async function onFirstPick(e) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    const msg = await send(f, "");
    if (msg) toast({ title: "Not saved", description: msg, variant: "destructive" });
  }

  async function submitWithPin() {
    if (!file || pin.length !== PIN_LENGTH) return;
    if ((await send(file, pin)) === null) closeDialog();
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-7 text-xs gap-1.5"
        disabled={busy || disabled}
        onClick={() => (needsPin ? setOpen(true) : inputRef.current?.click())}
      >
        {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : needsPin ? <Lock className="w-3 h-3" /> : <Upload className="w-3 h-3" />}
        {busy ? "Saving..." : "Upload"}
      </Button>
      <input ref={inputRef} type="file" className="hidden" accept={ACCEPT} onChange={onFirstPick} />

      <Dialog open={open} onOpenChange={(v) => { if (!v) closeDialog(); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock className="w-4 h-4" /> Add Another Locked File
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              A file is already saved on this tab, so adding another needs your PIN.
            </p>
            <Input type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] || null)} />
            <Input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={PIN_LENGTH}
              placeholder={`${PIN_LENGTH}-digit PIN`}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, PIN_LENGTH))}
              onKeyDown={(e) => e.key === "Enter" && submitWithPin()}
              className="font-mono text-center text-lg tracking-widest"
            />
            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button onClick={submitWithPin} disabled={busy || !file || pin.length !== PIN_LENGTH}>
              {busy ? "Saving..." : "Upload"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Rows for one locked tab. `status` is "ok" | "no_access" | "unavailable". */
export function StaffLockedList({ docs, status, label, onChanged }) {
  const who = usePersonLabel();
  if (status === "no_access") {
    return (
      <EmptyState
        icon={Lock}
        title="No access"
        description="Your role can't open locked staff documents."
      />
    );
  }
  if (status === "unavailable") {
    return (
      <EmptyState
        icon={Lock}
        title="Not available yet"
        description="Locked staff documents are still being set up. Try again later."
      />
    );
  }
  if (docs.length === 0) {
    return (
      <EmptyState
        icon={Lock}
        title={`No ${label} on file`}
        description="Upload the first file above. After it's saved, opening it needs your PIN."
      />
    );
  }
  return (
    <div className="space-y-1">
      {docs.map((d) => (
        <div key={d.id} className="flex items-center gap-2 p-2 rounded-md hover:bg-accent">
          <Lock className="w-4 h-4 text-amber-600 shrink-0" />
          <span className="text-xs text-foreground flex-1 min-w-0 truncate">
            Locked file
            <span className="text-muted-foreground">
              {" "}· added {fmtDate(d.created_at)}{(d.uploaded_by_name || who(d.uploaded_by_email)) ? ` by ${d.uploaded_by_name || who(d.uploaded_by_email)}` : ""}
            </span>
          </span>
          <PinLockedDocActions
            kind="staff"
            docType={d.doc_type}
            documentId={d.id}
            showDelete
            onDeleted={onChanged}
            viewClassName="p-1 rounded hover:bg-accent text-primary"
            deleteClassName="p-1 rounded hover:bg-destructive/10 text-destructive"
          />
        </div>
      ))}
    </div>
  );
}
