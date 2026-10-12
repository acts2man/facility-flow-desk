import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import {
  PARTY_SIDES, DEFAULT_STATUSES, COURT_DATE_STATUSES,
  partySideLabel, defaultStatusLabel, courtDateStatusLabel, attorneyLabel, isDefaultAlert,
  sortCourtDates, formatCourtTime, NO_ATTORNEY_LABEL,
} from "@/lib/legalCases";
import {
  listParties, addParty, updateParty, removeParty,
  listCourtDates, addCourtDate, updateCourtDate, removeCourtDate,
} from "@/lib/legalCasesData";
import { Field } from "@/components/lawsuits/CaseDialogs";
import { invalidateLawsuitQueries } from "@/components/lawsuits/LogUpdateDialog";

const toForm = (row, empty) => Object.fromEntries(Object.keys(empty).map((k) => [k, row?.[k] ?? empty[k]]));

function ConfirmRemove({ open, onOpenChange, title, onConfirm }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>It is hidden from the case and kept in the case audit.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Remove</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ── Parties ─────────────────────────────────────────────────────────────────

const EMPTY_PARTY = {
  name: "", side: "defendant", is_our_side: false, attorney_name: "", attorney_firm: "",
  default_status: "none", default_status_date: "", notes: "",
};

function PartyDialog({ open, onOpenChange, legalCase, party }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState(EMPTY_PARTY);
  useEffect(() => { if (open) setF(toForm(party, EMPTY_PARTY)); }, [open, party]);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? e.target.value : e }));
  const save = useMutation({
    mutationFn: () => {
      const row = { ...f, default_status_date: f.default_status === "none" ? null : f.default_status_date };
      return party ? updateParty(party.id, row) : addParty(legalCase.id, row);
    },
    onSuccess: () => { invalidateLawsuitQueries(qc, legalCase.id); onOpenChange(false); },
    onError: (e) => toast({ title: "Could not save the party", description: e.message, variant: "destructive" }),
  });
  const valid = String(f.name).trim() && f.side && f.default_status;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{party ? "Edit party" : "Add party"}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Name *" htmlFor="pt-name" className="sm:col-span-2"><Input id="pt-name" value={f.name} onChange={set("name")} /></Field>
          <Field label="Side *" htmlFor="pt-side">
            <Select value={f.side} onValueChange={set("side")}>
              <SelectTrigger id="pt-side"><SelectValue /></SelectTrigger>
              <SelectContent>{PARTY_SIDES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <div className="flex items-end gap-2 pb-2">
            <Checkbox id="pt-ours" checked={Boolean(f.is_our_side)} onCheckedChange={(v) => setF((p) => ({ ...p, is_our_side: Boolean(v) }))} />
            <label htmlFor="pt-ours" className="text-sm">Our side</label>
          </div>
          <Field label="Attorney" htmlFor="pt-att"><Input id="pt-att" value={f.attorney_name} onChange={set("attorney_name")} /></Field>
          <Field label="Attorney firm" htmlFor="pt-firm"><Input id="pt-firm" value={f.attorney_firm} onChange={set("attorney_firm")} /></Field>
          <Field label="Default status" htmlFor="pt-def">
            <Select value={f.default_status} onValueChange={set("default_status")}>
              <SelectTrigger id="pt-def"><SelectValue /></SelectTrigger>
              <SelectContent>{DEFAULT_STATUSES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          {f.default_status !== "none" && (
            <Field label="Status date" htmlFor="pt-def-date"><Input id="pt-def-date" type="date" value={f.default_status_date || ""} onChange={set("default_status_date")} /></Field>
          )}
          <Field label="Notes" htmlFor="pt-notes" className="sm:col-span-2"><Textarea id="pt-notes" rows={3} value={f.notes} onChange={set("notes")} /></Field>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PartiesTab({ legalCase }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: parties = [] } = useQuery({ queryKey: ["lawsuit", legalCase.id, "parties"], queryFn: () => listParties(legalCase.id) });
  const [editing, setEditing] = useState(null); // null | "new" | row
  const [removing, setRemoving] = useState(null);
  const resolved = legalCase.stage === "resolved";
  const remove = useMutation({
    mutationFn: () => removeParty(removing.id),
    onSuccess: () => { invalidateLawsuitQueries(qc, legalCase.id); setRemoving(null); },
    onError: (e) => toast({ title: "Could not remove", description: e.message, variant: "destructive" }),
  });
  // Plaintiff side first, then defendants, cross-complainants, cross-defendants, other.
  const sorted = useMemo(() => [...parties].sort((a, b) =>
    PARTY_SIDES.findIndex((s) => s.value === a.side) - PARTY_SIDES.findIndex((s) => s.value === b.side)), [parties]);
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-base">Parties</CardTitle>
        {!resolved && <Button size="sm" className="gap-1.5" onClick={() => setEditing("new")}><Plus className="w-4 h-4" /> Add party</Button>}
      </CardHeader>
      <CardContent>
        {sorted.length === 0 ? <p className="text-sm text-muted-foreground">No parties entered.</p> : (
          <ul className="divide-y">
            {sorted.map((p) => (
              <li key={p.id} className="py-3 flex flex-wrap items-start gap-x-3 gap-y-1">
                <div className="flex-1 min-w-[12rem] space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{p.name}</span>
                    <Badge variant="secondary">{partySideLabel(p.side)}</Badge>
                    {p.is_our_side && <Badge variant="outline">Our side</Badge>}
                    {isDefaultAlert(p) && <Badge variant="destructive">Default</Badge>}
                  </div>
                  <p className={`text-sm ${attorneyLabel(p) === NO_ATTORNEY_LABEL ? "text-muted-foreground" : ""}`}>
                    Attorney: {attorneyLabel(p)}
                  </p>
                  <p className="text-sm">
                    {defaultStatusLabel(p.default_status)}
                    {p.default_status !== "none" && p.default_status_date ? ` · ${p.default_status_date}` : ""}
                  </p>
                  {p.notes && <p className="text-xs text-muted-foreground whitespace-pre-wrap">{p.notes}</p>}
                </div>
                {!resolved && (
                  <span className="flex gap-1">
                    <Button size="icon" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}><Pencil className="w-4 h-4" /></Button>
                    <Button size="icon" variant="ghost" aria-label={`Remove ${p.name}`} onClick={() => setRemoving(p)}><Trash2 className="w-4 h-4" /></Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <PartyDialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} legalCase={legalCase}
        party={editing && editing !== "new" ? editing : null} />
      <ConfirmRemove open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${removing?.name || "this party"}?`} onConfirm={() => remove.mutate()} />
    </Card>
  );
}

// ── Court dates ─────────────────────────────────────────────────────────────

const EMPTY_COURT_DATE = {
  event_type: "", event_date: "", event_time: "", department: "", location: "", status: "scheduled", notes: "",
};

function CourtDateDialog({ open, onOpenChange, legalCase, courtDate }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState(EMPTY_COURT_DATE);
  useEffect(() => {
    if (!open) return;
    const row = toForm(courtDate, EMPTY_COURT_DATE);
    // <input type="time"> takes HH:MM; the column returns HH:MM:SS.
    setF({ ...row, event_time: String(row.event_time || "").slice(0, 5),
      department: courtDate ? row.department : (legalCase.department || "") });
  }, [open, courtDate, legalCase.department]);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? e.target.value : e }));
  const save = useMutation({
    mutationFn: () => (courtDate ? updateCourtDate(courtDate.id, f) : addCourtDate(legalCase.id, f)),
    onSuccess: () => { invalidateLawsuitQueries(qc, legalCase.id); onOpenChange(false); },
    onError: (e) => toast({ title: "Could not save the court date", description: e.message, variant: "destructive" }),
  });
  const valid = String(f.event_type).trim() && f.event_date && f.status;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{courtDate ? "Edit court date" : "Add court date"}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Event *" htmlFor="cd-type" className="sm:col-span-2">
            <Input id="cd-type" placeholder="e.g. Initial Case Management Conference" value={f.event_type} onChange={set("event_type")} />
          </Field>
          <Field label="Date *" htmlFor="cd-date"><Input id="cd-date" type="date" value={f.event_date} onChange={set("event_date")} /></Field>
          <Field label="Time" htmlFor="cd-time"><Input id="cd-time" type="time" value={f.event_time} onChange={set("event_time")} /></Field>
          <Field label="Department" htmlFor="cd-dept"><Input id="cd-dept" value={f.department} onChange={set("department")} /></Field>
          <Field label="Status *" htmlFor="cd-status">
            <Select value={f.status} onValueChange={set("status")}>
              <SelectTrigger id="cd-status"><SelectValue /></SelectTrigger>
              <SelectContent>{COURT_DATE_STATUSES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Location" htmlFor="cd-loc" className="sm:col-span-2"><Input id="cd-loc" value={f.location} onChange={set("location")} /></Field>
          <Field label="Notes" htmlFor="cd-notes" className="sm:col-span-2"><Textarea id="cd-notes" rows={3} value={f.notes} onChange={set("notes")} /></Field>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CourtDatesTab({ legalCase }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();
  const { data: rows = [] } = useQuery({ queryKey: ["lawsuit", legalCase.id, "court-dates"], queryFn: () => listCourtDates(legalCase.id) });
  const [editing, setEditing] = useState(null); // null | "new" | row
  const [removing, setRemoving] = useState(null);
  const resolved = legalCase.stage === "resolved";
  const sorted = useMemo(() => sortCourtDates(rows), [rows]);
  const remove = useMutation({
    mutationFn: () => removeCourtDate(removing.id),
    onSuccess: () => { invalidateLawsuitQueries(qc, legalCase.id); setRemoving(null); },
    onError: (e) => toast({ title: "Could not remove", description: e.message, variant: "destructive" }),
  });
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-base">Court dates</CardTitle>
        {!resolved && <Button size="sm" className="gap-1.5" onClick={() => setEditing("new")}><Plus className="w-4 h-4" /> Add court date</Button>}
      </CardHeader>
      <CardContent>
        {sorted.length === 0 ? <p className="text-sm text-muted-foreground">No court dates entered.</p> : (
          <ul className="divide-y">
            {sorted.map((d) => {
              const stale = d.status === "scheduled" && d.event_date < today;
              return (
                <li key={d.id} className="py-3 flex flex-wrap items-start gap-x-3 gap-y-1">
                  <div className="w-28 shrink-0">
                    <p className={`text-sm font-medium ${stale ? "text-red-600" : ""}`}>{d.event_date}</p>
                    {d.event_time && <p className="text-xs text-muted-foreground">{formatCourtTime(d.event_time)}</p>}
                  </div>
                  <div className="flex-1 min-w-[12rem] space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{d.event_type}</span>
                      <Badge variant={d.status === "scheduled" ? "default" : "secondary"}>{courtDateStatusLabel(d.status)}</Badge>
                      {stale && <span className="text-xs text-red-600">Past date still marked scheduled</span>}
                    </div>
                    {(d.department || d.location) && (
                      <p className="text-sm text-muted-foreground">{[d.department, d.location].filter(Boolean).join(" · ")}</p>
                    )}
                    {d.notes && <p className="text-xs text-muted-foreground whitespace-pre-wrap">{d.notes}</p>}
                  </div>
                  {!resolved && (
                    <span className="flex gap-1">
                      <Button size="icon" variant="ghost" aria-label={`Edit ${d.event_type}`} onClick={() => setEditing(d)}><Pencil className="w-4 h-4" /></Button>
                      <Button size="icon" variant="ghost" aria-label={`Remove ${d.event_type}`} onClick={() => setRemoving(d)}><Trash2 className="w-4 h-4" /></Button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
      <CourtDateDialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} legalCase={legalCase}
        courtDate={editing && editing !== "new" ? editing : null} />
      <ConfirmRemove open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}
        title="Remove this court date?" onConfirm={() => remove.mutate()} />
    </Card>
  );
}
