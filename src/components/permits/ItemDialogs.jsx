import React, { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import {
  STAGES, KINDS, OUTCOMES, WEEKDAYS, stageLabel, outcomeLabel, effectiveLlcId, facilityLabel, shouldOfferResolve,
} from "@/lib/permitItems";
import { createItem, moveStage, resolveItem, removeItem } from "@/lib/permitItemsData";
import { invalidatePermitQueries } from "@/components/permits/LogUpdateDialog";

const NONE = "__none__";

export function Field({ label, htmlFor, children, className = "" }) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

/** Home picker. The item's LLC follows the home (Facility → llc_id). */
export function FacilitySelect({ id, facilities, value, onChange }) {
  const sorted = [...(facilities || [])].sort((a, b) => facilityLabel(a).localeCompare(facilityLabel(b)));
  return (
    <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger id={id}><SelectValue placeholder="Choose a home" /></SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>No home</SelectItem>
        {sorted.map((f) => <SelectItem key={f.id} value={f.id}>{facilityLabel(f)}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/**
 * LLC picker — LLC names, never bare codes. When a home is chosen the LLC is
 * DERIVED from it and shown read-only, so a conflicting LLC cannot be entered
 * (the database ignores a client llc_id whenever facility_id is set).
 */
export function LlcSelect({ id, llcs, value, onChange, facilityId, facilities }) {
  const sorted = sortLlcsByLabel(llcs || []);
  if (facilityId) {
    const derived = effectiveLlcId({ facilityId }, facilities);
    return (
      <div id={id} className="h-10 rounded-md border bg-muted/40 px-3 flex items-center text-sm">
        {derived ? llcShortName(derived, Object.fromEntries((llcs || []).map((l) => [l.llc_id, l]))) : "No LLC on this home"}
        <span className="ml-auto text-xs text-muted-foreground">from the home</span>
      </div>
    );
  }
  return (
    <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger id={id}><SelectValue placeholder="Choose an LLC" /></SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>Not set</SelectItem>
        {sorted.map((l) => <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l)}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/** The editable item fields — shared by Add item and the Overview tab. */
export function ItemFields({ f, set, setF, llcs, facilities, idPrefix }) {
  const id = (k) => `${idPrefix}-${k}`;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <Field label="Kind" htmlFor={id("kind")}>
        <Select value={f.kind || "permit"} onValueChange={set("kind")}>
          <SelectTrigger id={id("kind")}><SelectValue /></SelectTrigger>
          <SelectContent>{KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <Field label="Nickname (task title) *" htmlFor={id("nick")}><Input id={id("nick")} value={f.nickname} onChange={set("nickname")} /></Field>
      <Field label="Description" htmlFor={id("desc")} className="sm:col-span-2">
        <Textarea id={id("desc")} rows={2} value={f.description} onChange={set("description")} />
      </Field>
      <Field label="Agency / jurisdiction" htmlFor={id("agency")}><Input id={id("agency")} value={f.agency} onChange={set("agency")} /></Field>
      <Field label="Permit / reference number" htmlFor={id("ref")}><Input id={id("ref")} value={f.reference_number} onChange={set("reference_number")} /></Field>
      <Field label="Address" htmlFor={id("addr")} className="sm:col-span-2"><Input id={id("addr")} value={f.address} onChange={set("address")} /></Field>
      <Field label="Home" htmlFor={id("fac")}>
        <FacilitySelect id={id("fac")} facilities={facilities} value={f.facility_id}
          onChange={(v) => setF((p) => ({ ...p, facility_id: v, llc_id: v ? effectiveLlcId({ facilityId: v }, facilities) || "" : p.llc_id }))} />
      </Field>
      <Field label="LLC" htmlFor={id("llc")}>
        <LlcSelect id={id("llc")} llcs={llcs} value={f.llc_id} onChange={set("llc_id")} facilityId={f.facility_id} facilities={facilities} />
      </Field>
      <Field label="Status (one line)" htmlFor={id("status")} className="sm:col-span-2">
        <Input id={id("status")} maxLength={200} value={f.status_summary} onChange={set("status_summary")} />
      </Field>
      <Field label="Responsible person" htmlFor={id("resp")}><Input id={id("resp")} value={f.responsible_person} onChange={set("responsible_person")} /></Field>
      <Field label="Target date" htmlFor={id("target")}><Input id={id("target")} type="date" value={f.target_date} onChange={set("target_date")} /></Field>
      <div className="grid grid-cols-2 gap-3 sm:col-span-2">
        <Field label="Review every (days)" htmlFor={id("every")}>
          <Input id={id("every")} type="number" min="1" max="365" value={f.review_every_days} onChange={set("review_every_days")} />
        </Field>
        <Field label="Review day" htmlFor={id("wd")}>
          <Select value={f.review_weekday === "" || f.review_weekday == null ? NONE : String(f.review_weekday)}
            onValueChange={(v) => setF((p) => ({ ...p, review_weekday: v === NONE ? "" : Number(v) }))}>
            <SelectTrigger id={id("wd")}><SelectValue /></SelectTrigger>
            <SelectContent>
              {WEEKDAYS.map((w) => <SelectItem key={w.value} value={String(w.value)}>{w.label}</SelectItem>)}
              <SelectItem value={NONE}>Any day</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
    </div>
  );
}

const EMPTY_ITEM = {
  kind: "permit", nickname: "", description: "", agency: "", reference_number: "", address: "",
  facility_id: "", llc_id: "", stage: "plan_drafted", stage_reached_on: "", status_summary: "",
  responsible_person: "", target_date: "", review_every_days: 7, review_weekday: 1,
};

/** Add item → permit_item_create (creates the item, its first stage event and its ONE review task). */
export function AddItemDialog({ open, onOpenChange, llcs, facilities, onCreated }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState(EMPTY_ITEM);
  useEffect(() => { if (open) setF({ ...EMPTY_ITEM, stage_reached_on: todayLA() }); }, [open]);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? e.target.value : e }));

  const save = useMutation({
    mutationFn: () => createItem({
      ...f,
      llc_id: effectiveLlcId({ facilityId: f.facility_id, llcId: f.llc_id }, facilities) || "",
      review_every_days: Number(f.review_every_days) || 7,
      review_weekday: f.review_weekday === "" || f.review_weekday == null ? null : Number(f.review_weekday),
    }),
    onSuccess: (row) => {
      invalidatePermitQueries(qc, row?.id);
      toast({ title: "Item added", description: "A weekly review task was created for the executive team." });
      onOpenChange(false);
      onCreated?.(row);
    },
    onError: (e) => toast({ title: "Could not add the item", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add permit or project</DialogTitle>
          <DialogDescription>The review task is titled with the nickname.</DialogDescription>
        </DialogHeader>
        <ItemFields f={f} set={set} setF={setF} llcs={llcs} facilities={facilities} idPrefix="pa" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
          <Field label="Current stage" htmlFor="pa-stage">
            <Select value={f.stage} onValueChange={set("stage")}>
              <SelectTrigger id="pa-stage"><SelectValue /></SelectTrigger>
              <SelectContent>{STAGES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Stage reached on" htmlFor="pa-reached"><Input id="pa-reached" type="date" value={f.stage_reached_on} onChange={set("stage_reached_on")} /></Field>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!f.nickname.trim() || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Adding…" : "Add item"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Move stage — any stage, forward, skipping or BACK (Corrections requested →
 * Submitted), with the date it was reached. Reaching Final does not close the
 * item: onReachedFinal lets the page ask "Resolve now?".
 */
export function MoveStageDialog({ open, onOpenChange, item, onReachedFinal }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const options = STAGES.filter((s) => s.value !== item?.stage);
  const [stage, setStage] = useState("");
  const [reachedOn, setReachedOn] = useState(todayLA());
  useEffect(() => { if (open) { setStage(options[0]?.value || ""); setReachedOn(todayLA()); }
  }, [open, item?.stage]);

  const save = useMutation({
    mutationFn: () => moveStage({ itemId: item.id, stage, reachedOn }),
    onSuccess: () => {
      invalidatePermitQueries(qc, item.id);
      toast({ title: `Moved to ${stageLabel(stage)}` });
      onOpenChange(false);
      if (shouldOfferResolve(stage)) onReachedFinal?.();
    },
    onError: (e) => toast({ title: "Could not move the stage", description: e.message, variant: "destructive" }),
  });
  if (!item) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md w-[calc(100vw-2rem)]">
        <DialogHeader>
          <DialogTitle>Move stage</DialogTitle>
          <DialogDescription>Now: {stageLabel(item.stage)}. Stages can be skipped or moved back; every move is kept.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field label="New stage" htmlFor="pms-stage">
            <Select value={stage} onValueChange={setStage}>
              <SelectTrigger id="pms-stage"><SelectValue /></SelectTrigger>
              <SelectContent>{options.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Date reached" htmlFor="pms-date"><Input id="pms-date" type="date" value={reachedOn} onChange={(e) => setReachedOn(e.target.value)} /></Field>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!stage || !reachedOn || save.isPending} onClick={() => save.mutate()}>Move</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Shown right after a move to Final: the item stays open unless they choose Resolve. */
export function ResolveNowPrompt({ open, onOpenChange, onResolve }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Resolve now?</AlertDialogTitle>
          <AlertDialogDescription>
            This item reached Final. Resolving closes the weekly review task for everyone. You can also keep it open and resolve later.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not yet</AlertDialogCancel>
          <AlertDialogAction onClick={onResolve}>Resolve…</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Resolve — outcome, text, date, then a confirm step. Closes the review task. Works from any stage. */
export function ResolveDialog({ open, onOpenChange, item }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [outcome, setOutcome] = useState("");
  const [text, setText] = useState("");
  const [resolvedOn, setResolvedOn] = useState(todayLA());
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { if (open) { setOutcome(""); setText(""); setResolvedOn(todayLA()); setConfirming(false); } }, [open]);

  const save = useMutation({
    mutationFn: () => resolveItem({ itemId: item.id, outcome, resolutionText: text, resolvedOn }),
    onSuccess: () => {
      invalidatePermitQueries(qc, item.id);
      toast({ title: "Item resolved", description: "The review task is closed." });
      onOpenChange(false);
    },
    onError: (e) => toast({ title: "Could not resolve", description: e.message, variant: "destructive" }),
  });
  if (!item) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Resolve — {item.nickname}</DialogTitle>
          <DialogDescription>Closes the weekly review task. The stage stays where it is ({stageLabel(item.stage)}).</DialogDescription>
        </DialogHeader>
        {!confirming ? (
          <div className="space-y-3">
            <Field label="Outcome *" htmlFor="prs-outcome">
              <Select value={outcome} onValueChange={setOutcome}>
                <SelectTrigger id="prs-outcome"><SelectValue placeholder="Choose…" /></SelectTrigger>
                <SelectContent>{OUTCOMES.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Resolution note" htmlFor="prs-text"><Textarea id="prs-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <Field label="Resolved on" htmlFor="prs-on"><Input id="prs-on" type="date" value={resolvedOn} onChange={(e) => setResolvedOn(e.target.value)} /></Field>
          </div>
        ) : (
          <div className="rounded-md border p-3 text-sm space-y-1">
            <p className="font-medium">Resolve this item?</p>
            <p>Outcome: {outcomeLabel(outcome)}</p>
            <p>Resolved on: {resolvedOn}</p>
            <p className="text-muted-foreground">The review task closes. Updates can no longer be logged.</p>
          </div>
        )}
        <DialogFooter className="gap-2">
          {!confirming ? (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button disabled={!outcome || !resolvedOn} onClick={() => setConfirming(true)}>Continue</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => setConfirming(false)}>Back</Button>
              <Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Resolving…" : "Confirm resolve"}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Remove — soft delete. The item leaves the list, the dashboard and every queue; history is kept. */
export function RemoveItemDialog({ open, onOpenChange, item, onRemoved }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  useEffect(() => { if (open) setReason(""); }, [open]);
  const save = useMutation({
    mutationFn: () => removeItem({ itemId: item.id, reason }),
    onSuccess: () => {
      invalidatePermitQueries(qc, item.id);
      toast({ title: "Item removed", description: "Its review task was cancelled. The history is kept." });
      onOpenChange(false);
      onRemoved?.();
    },
    onError: (e) => toast({ title: "Could not remove", description: e.message, variant: "destructive" }),
  });
  if (!item) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md w-[calc(100vw-2rem)]">
        <DialogHeader>
          <DialogTitle>Remove — {item.nickname}</DialogTitle>
          <DialogDescription>
            For an item entered by mistake or no longer tracked. It disappears from the list, the dashboard and every
            executive&apos;s task queue, and its review task is cancelled. Updates, documents and the audit trail are kept.
          </DialogDescription>
        </DialogHeader>
        <Field label="Reason" htmlFor="prm-reason"><Input id="prm-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Keep</Button>
          <Button variant="destructive" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Removing…" : "Remove item"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
