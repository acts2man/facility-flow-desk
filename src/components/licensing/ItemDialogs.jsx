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
  KINDS, OUTCOMES, WEEKDAYS, ENFORCEMENT_ACTION_SUGGESTIONS, stagesFor, firstStage, stageLabel, kindLabel,
  outcomeLabel, effectiveLlcId, facilityLabel, shouldOfferResolve,
} from "@/lib/licensingItems";
import { createItem, moveStage, resolveItem, removeItem } from "@/lib/licensingItemsData";
import { invalidateLicensingQueries } from "@/components/licensing/LogUpdateDialog";
import ResponsiblePersonField from "@/components/licensing/ResponsiblePersonField";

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
 * LLC picker — LLC names, never bare codes. With a home chosen the LLC is
 * DERIVED from it and shown read-only (the database ignores a client llc_id
 * whenever facility_id is set).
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

/**
 * The editable item fields — shared by Add item and the Overview tab. The kind
 * is chosen only when adding (it is fixed afterwards), so it is not here.
 */
export function ItemFields({ f, set, setF, llcs, facilities, idPrefix }) {
  const id = (k) => `${idPrefix}-${k}`;
  const listId = `${idPrefix}-enf-suggestions`;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <Field label="Nickname (task title) *" htmlFor={id("nick")} className="sm:col-span-2">
        <Input id={id("nick")} value={f.nickname} onChange={set("nickname")} />
      </Field>
      <Field label="Description" htmlFor={id("desc")} className="sm:col-span-2">
        <Textarea id={id("desc")} rows={2} value={f.description} onChange={set("description")} />
      </Field>
      {f.kind === "enforcement" && (
        <Field label="Enforcement action" htmlFor={id("enf")} className="sm:col-span-2">
          <Input id={id("enf")} list={listId} value={f.enforcement_action_type} onChange={set("enforcement_action_type")}
            placeholder="e.g. NCC, citation, plan of correction" />
          <datalist id={listId}>{ENFORCEMENT_ACTION_SUGGESTIONS.map((v) => <option key={v} value={v} />)}</datalist>
        </Field>
      )}
      <Field label="Licensee / applicant" htmlFor={id("lic")}><Input id={id("lic")} value={f.licensee_name} onChange={set("licensee_name")} /></Field>
      <Field label="CCLD facility / application number" htmlFor={id("ccld")}><Input id={id("ccld")} value={f.ccld_number} onChange={set("ccld_number")} /></Field>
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
      <Field label="Responsible person" htmlFor={id("resp")}><ResponsiblePersonField id={id("resp")} f={f} setF={setF} /></Field>
      <Field label="Next deadline (e.g. response due)" htmlFor={id("deadline")}>
        <Input id={id("deadline")} type="date" value={f.next_deadline_date} onChange={set("next_deadline_date")} />
      </Field>
      <Field label="Target date" htmlFor={id("target")}><Input id={id("target")} type="date" value={f.target_date} onChange={set("target_date")} /></Field>
      <div className="grid grid-cols-2 gap-3">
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
  kind: "", nickname: "", description: "", enforcement_action_type: "", licensee_name: "", ccld_number: "",
  address: "", facility_id: "", llc_id: "", stage: "", stage_reached_on: "", status_summary: "",
  responsible_person: "", responsible_user_id: "", next_deadline_date: "", target_date: "", review_every_days: 7, review_weekday: 1,
};

/** Add item → licensing_item_create (the item, its first stage event and its ONE review task). */
export function AddItemDialog({ open, onOpenChange, llcs, facilities, onCreated }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState(EMPTY_ITEM);
  useEffect(() => { if (open) setF({ ...EMPTY_ITEM, stage_reached_on: todayLA() }); }, [open]);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? e.target.value : e }));

  const save = useMutation({
    mutationFn: () => createItem({
      ...f,
      enforcement_action_type: f.kind === "enforcement" ? f.enforcement_action_type : "",
      llc_id: effectiveLlcId({ facilityId: f.facility_id, llcId: f.llc_id }, facilities) || "",
      review_every_days: Number(f.review_every_days) || 7,
      review_weekday: f.review_weekday === "" || f.review_weekday == null ? null : Number(f.review_weekday),
    }),
    onSuccess: (row) => {
      invalidateLicensingQueries(qc, row?.id);
      toast({ title: "Item added", description: f.responsible_user_id ? "A weekly review task was created and assigned." : "A weekly review task was created for the licensing team." });
      onOpenChange(false);
      onCreated?.(row);
    },
    onError: (e) => toast({ title: "Could not add the item", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add licensing item</DialogTitle>
          <DialogDescription>The kind cannot be changed later. The review task is titled with the nickname.</DialogDescription>
        </DialogHeader>
        <Field label="Kind *" htmlFor="la-kind" className="mb-3">
          <Select value={f.kind} onValueChange={(v) => setF((p) => ({ ...p, kind: v, stage: firstStage(v) || "" }))}>
            <SelectTrigger id="la-kind"><SelectValue placeholder="Choose…" /></SelectTrigger>
            <SelectContent>{KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        {f.kind && (
          <>
            <ItemFields f={f} set={set} setF={setF} llcs={llcs} facilities={facilities} idPrefix="la" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
              <Field label="Current stage" htmlFor="la-stage">
                <Select value={f.stage} onValueChange={set("stage")}>
                  <SelectTrigger id="la-stage"><SelectValue /></SelectTrigger>
                  <SelectContent>{stagesFor(f.kind).map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field label="Stage reached on" htmlFor="la-reached"><Input id="la-reached" type="date" value={f.stage_reached_on} onChange={set("stage_reached_on")} /></Field>
            </div>
          </>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!f.kind || !f.nickname.trim() || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Adding…" : "Add item"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Move stage — any stage of the item's own kind, forward, skipping or BACK.
 * Reaching the kind's last stage does not close the item: onReachedLast lets
 * the page ask "Resolve now?".
 */
export function MoveStageDialog({ open, onOpenChange, item, onReachedLast }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const options = stagesFor(item?.kind).filter((s) => s.value !== item?.stage);
  const [stage, setStage] = useState("");
  const [reachedOn, setReachedOn] = useState(todayLA());
  useEffect(() => { if (open) { setStage(options[0]?.value || ""); setReachedOn(todayLA()); }
  }, [open, item?.stage]);

  const save = useMutation({
    mutationFn: () => moveStage({ itemId: item.id, stage, reachedOn }),
    onSuccess: () => {
      invalidateLicensingQueries(qc, item.id);
      toast({ title: `Moved to ${stageLabel(stage)}` });
      onOpenChange(false);
      if (shouldOfferResolve(item.kind, stage)) onReachedLast?.();
    },
    onError: (e) => toast({ title: "Could not move the stage", description: e.message, variant: "destructive" }),
  });
  if (!item) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md w-[calc(100vw-2rem)]">
        <DialogHeader>
          <DialogTitle>Move stage</DialogTitle>
          <DialogDescription>{kindLabel(item.kind)} — now: {stageLabel(item.stage)}. Stages can be skipped or moved back; every move is kept.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field label="New stage" htmlFor="lms-stage">
            <Select value={stage} onValueChange={setStage}>
              <SelectTrigger id="lms-stage"><SelectValue /></SelectTrigger>
              <SelectContent>{options.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Date reached" htmlFor="lms-date"><Input id="lms-date" type="date" value={reachedOn} onChange={(e) => setReachedOn(e.target.value)} /></Field>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!stage || !reachedOn || save.isPending} onClick={() => save.mutate()}>Move</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Shown right after a move to the kind's last stage: the item stays open unless they choose Resolve. */
export function ResolveNowPrompt({ open, onOpenChange, onResolve }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Resolve now?</AlertDialogTitle>
          <AlertDialogDescription>
            This item reached its last stage. Resolving closes the weekly review task for everyone. You can also keep it open and resolve later.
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

/** Resolve — outcome, note, date, then a confirm step. Closes the review task. Works from any stage. */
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
      invalidateLicensingQueries(qc, item.id);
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
            <Field label="Outcome *" htmlFor="lrs-outcome">
              <Select value={outcome} onValueChange={setOutcome}>
                <SelectTrigger id="lrs-outcome"><SelectValue placeholder="Choose…" /></SelectTrigger>
                <SelectContent>{OUTCOMES.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Resolution note" htmlFor="lrs-text"><Textarea id="lrs-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <Field label="Resolved on" htmlFor="lrs-on"><Input id="lrs-on" type="date" value={resolvedOn} onChange={(e) => setResolvedOn(e.target.value)} /></Field>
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

/**
 * Remove — soft delete, executive_director / app_manager only (the page shows
 * the button only to them; licensing_item_remove refuses everyone else). The
 * item leaves the list, the dashboard and every queue; history is kept.
 */
export function RemoveItemDialog({ open, onOpenChange, item, onRemoved }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  useEffect(() => { if (open) setReason(""); }, [open]);
  const save = useMutation({
    mutationFn: () => removeItem({ itemId: item.id, reason }),
    onSuccess: () => {
      invalidateLicensingQueries(qc, item.id);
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
            For an item entered by mistake (or with the wrong kind). It disappears from the list, the dashboard and
            every task queue, and its review task is cancelled. Updates, documents and the audit trail are kept.
          </DialogDescription>
        </DialogHeader>
        <Field label="Reason" htmlFor="lrm-reason"><Input id="lrm-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Keep</Button>
          <Button variant="destructive" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Removing…" : "Remove item"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
