import React, { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import {
  SESSION_KINDS, SESSION_STATUSES, sessionToInput, inputToSession, validateSession,
} from "@/lib/adminCertificates";
import { createSession, updateSession } from "@/lib/adminCertificatesData";
import { useInvalidateAdminCert } from "@/hooks/useAdminCertData";

const blank = (certificateId) => ({ certificate_id: certificateId || "", kind: "training_class", title: "", location: "", start_local: "", status: "booked" });

/**
 * Add or edit a training class / exam attempt. The date and time are typed in PACIFIC time and stored as an absolute
 * instant (inputToSession), whatever time zone the laptop is set to.
 * `certificates` is [{ id, label }] for the picker; pass `fixedCertificateId` to lock it (the per-certificate list).
 */
export default function SessionDialog({ open, onOpenChange, session, certificates = [], fixedCertificateId = null }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const [form, setForm] = useState(blank(fixedCertificateId));
  const [errors, setErrors] = useState({});
  useEffect(() => {
    if (!open) return;
    setErrors({});
    setForm(session
      ? { certificate_id: session.certificate_id, kind: session.kind, title: session.title || "", location: session.location || "", start_local: sessionToInput(session.start_at), status: session.status }
      : blank(fixedCertificateId));
  }, [open, session?.id, fixedCertificateId]);

  const save = useMutation({
    mutationFn: () => {
      const fields = { certificate_id: form.certificate_id, kind: form.kind, title: form.title, location: form.location, start_at: inputToSession(form.start_local), status: form.status };
      return session ? updateSession(session.id, fields) : createSession(fields);
    },
    onSuccess: () => { invalidate(); toast({ title: session ? "Session saved" : "Session added" }); onOpenChange(false); },
    onError: (e) => toast({ title: "Could not save the session", description: e.message, variant: "destructive" }),
  });
  const submit = () => {
    const errs = validateSession(form);
    setErrors(errs);
    if (!Object.keys(errs).length) save.mutate();
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{session ? "Edit session" : "Add session"}</DialogTitle>
          <DialogDescription>Times are Pacific time.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {!fixedCertificateId && (
            <div className="space-y-1">
              <Label>Certificate</Label>
              <Select value={form.certificate_id || undefined} onValueChange={(v) => setForm({ ...form, certificate_id: v })}>
                <SelectTrigger aria-label="Certificate"><SelectValue placeholder="Choose a certificate" /></SelectTrigger>
                <SelectContent>{certificates.map((c) => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}</SelectContent>
              </Select>
              {errors.certificate_id && <p className="text-xs text-red-600">{errors.certificate_id}</p>}
            </div>
          )}
          <div className="space-y-1">
            <Label>Kind</Label>
            <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v })}>
              <SelectTrigger aria-label="Kind"><SelectValue /></SelectTrigger>
              <SelectContent>{SESSION_KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}</SelectContent>
            </Select>
            {errors.kind && <p className="text-xs text-red-600">{errors.kind}</p>}
          </div>
          <div className="space-y-1">
            <Label htmlFor="session-title">Title</Label>
            <Input id="session-title" value={form.title} onChange={set("title")} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="session-location">Location</Label>
            <Input id="session-location" value={form.location} onChange={set("location")} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="session-when">Date and time (Pacific)</Label>
            <Input id="session-when" type="datetime-local" value={form.start_local} onChange={set("start_local")} />
            {errors.start_local && <p className="text-xs text-red-600">{errors.start_local}</p>}
          </div>
          {session && (
            <div className="space-y-1">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
                <SelectContent>{SESSION_STATUSES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
