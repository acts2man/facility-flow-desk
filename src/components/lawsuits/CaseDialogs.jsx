import React, { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import {
  MOVABLE_STAGES, DISCOVERY_TURNS, RESOLUTION_TYPES, WEEKDAYS, stageLabel, resolutionTypeLabel, formatMoney,
} from "@/lib/legalCases";
import { createCase, moveStage, resolveCase } from "@/lib/legalCasesData";
import { invalidateLawsuitQueries } from "@/components/lawsuits/LogUpdateDialog";

const NONE = "__none__";

export function Field({ label, htmlFor, children, className = "" }) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

/** LLC picker — LLC names, never bare codes. */
export function LlcSelect({ id, llcs, value, onChange, allowNone = true }) {
  const sorted = sortLlcsByLabel(llcs || []);
  return (
    <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger id={id}><SelectValue placeholder="Choose an LLC" /></SelectTrigger>
      <SelectContent>
        {allowNone && <SelectItem value={NONE}>Not set</SelectItem>}
        {sorted.map((l) => <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l)}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

const EMPTY_CASE = {
  nickname: "", legal_name: "", case_number: "", court: "", llc_id: "",
  judge: "", department: "", also_known_as: "", court_url: "",
  stage: "tracking", stage_reached_on: "", discovery_turn: "unknown", status_summary: "",
  served_on: "", attorney_name: "", attorney_firm: "", amount_claimed: "",
  review_every_days: 7, review_weekday: 1,
};

/** Add case → legal_case_create (creates the case, its first stage event and its ONE review task). */
export function AddCaseDialog({ open, onOpenChange, llcs, onCreated }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState(EMPTY_CASE);
  useEffect(() => { if (open) setF({ ...EMPTY_CASE, stage_reached_on: todayLA() }); }, [open]);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? e.target.value : e }));

  const save = useMutation({
    mutationFn: () => createCase({
      ...f,
      amount_claimed: f.amount_claimed === "" ? null : Number(f.amount_claimed),
      review_every_days: Number(f.review_every_days) || 7,
      review_weekday: f.review_weekday === "" || f.review_weekday == null ? null : Number(f.review_weekday),
    }),
    onSuccess: (row) => {
      invalidateLawsuitQueries(qc, row?.id);
      toast({ title: "Case added", description: "A weekly review task was created for the executive team." });
      onOpenChange(false);
      onCreated?.(row);
    },
    onError: (e) => toast({ title: "Could not add the case", description: e.message, variant: "destructive" }),
  });

  const valid = f.nickname.trim() && f.legal_name.trim();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add case</DialogTitle>
          <DialogDescription>The review task is titled with the nickname only.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Nickname *" htmlFor="ac-nick"><Input id="ac-nick" value={f.nickname} onChange={set("nickname")} /></Field>
          <Field label="Legal name (caption) *" htmlFor="ac-legal"><Input id="ac-legal" value={f.legal_name} onChange={set("legal_name")} /></Field>
          <Field label="Case number" htmlFor="ac-num"><Input id="ac-num" value={f.case_number} onChange={set("case_number")} /></Field>
          <Field label="Court" htmlFor="ac-court"><Input id="ac-court" value={f.court} onChange={set("court")} /></Field>
          <Field label="Judge" htmlFor="ac-judge"><Input id="ac-judge" value={f.judge} onChange={set("judge")} /></Field>
          <Field label="Department" htmlFor="ac-dept"><Input id="ac-dept" value={f.department} onChange={set("department")} /></Field>
          <Field label="Also known as" htmlFor="ac-aka"><Input id="ac-aka" value={f.also_known_as} onChange={set("also_known_as")} /></Field>
          <Field label="Court case link" htmlFor="ac-url"><Input id="ac-url" type="url" placeholder="https://" value={f.court_url} onChange={set("court_url")} /></Field>
          <Field label="LLC" htmlFor="ac-llc"><LlcSelect id="ac-llc" llcs={llcs} value={f.llc_id} onChange={set("llc_id")} /></Field>
          <Field label="Current stage" htmlFor="ac-stage">
            <Select value={f.stage} onValueChange={set("stage")}>
              <SelectTrigger id="ac-stage"><SelectValue /></SelectTrigger>
              <SelectContent>{MOVABLE_STAGES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Stage reached on" htmlFor="ac-reached"><Input id="ac-reached" type="date" value={f.stage_reached_on} onChange={set("stage_reached_on")} /></Field>
          {f.stage === "discovery" && (
            <Field label="Discovery — whose turn" htmlFor="ac-turn">
              <Select value={f.discovery_turn} onValueChange={set("discovery_turn")}>
                <SelectTrigger id="ac-turn"><SelectValue /></SelectTrigger>
                <SelectContent>{DISCOVERY_TURNS.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          )}
          <Field label="Served on" htmlFor="ac-served"><Input id="ac-served" type="date" value={f.served_on} onChange={set("served_on")} /></Field>
          <Field label="Status (one line)" htmlFor="ac-status" className="sm:col-span-2">
            <Input id="ac-status" maxLength={200} value={f.status_summary} onChange={set("status_summary")} />
          </Field>
          <Field label="Attorney" htmlFor="ac-att"><Input id="ac-att" value={f.attorney_name} onChange={set("attorney_name")} /></Field>
          <Field label="Attorney firm" htmlFor="ac-firm"><Input id="ac-firm" value={f.attorney_firm} onChange={set("attorney_firm")} /></Field>
          <Field label="Amount claimed" htmlFor="ac-amt"><Input id="ac-amt" type="number" min="0" step="0.01" value={f.amount_claimed} onChange={set("amount_claimed")} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Review every (days)" htmlFor="ac-every">
              <Input id="ac-every" type="number" min="1" max="365" value={f.review_every_days} onChange={set("review_every_days")} />
            </Field>
            <Field label="Review day" htmlFor="ac-wd">
              <Select value={f.review_weekday == null ? NONE : String(f.review_weekday)}
                onValueChange={(v) => setF((p) => ({ ...p, review_weekday: v === NONE ? null : Number(v) }))}>
                <SelectTrigger id="ac-wd"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {WEEKDAYS.map((w) => <SelectItem key={w.value} value={String(w.value)}>{w.label}</SelectItem>)}
                  <SelectItem value={NONE}>Any day</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Adding…" : "Add case"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Move stage — any non-resolved stage, forward, skipping or back, with the date it was reached. */
export function MoveStageDialog({ open, onOpenChange, legalCase }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const options = MOVABLE_STAGES.filter((s) => s.value !== legalCase?.stage);
  const [stage, setStage] = useState("");
  const [reachedOn, setReachedOn] = useState(todayLA());
  useEffect(() => { if (open) { setStage(options[0]?.value || ""); setReachedOn(todayLA()); } // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, legalCase?.stage]);

  const save = useMutation({
    mutationFn: () => moveStage({ caseId: legalCase.id, stage, reachedOn }),
    onSuccess: () => {
      invalidateLawsuitQueries(qc, legalCase.id);
      toast({ title: `Moved to ${stageLabel(stage)}` });
      onOpenChange(false);
    },
    onError: (e) => toast({ title: "Could not move the stage", description: e.message, variant: "destructive" }),
  });
  if (!legalCase) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md w-[calc(100vw-2rem)]">
        <DialogHeader>
          <DialogTitle>Move stage</DialogTitle>
          <DialogDescription>Now: {stageLabel(legalCase.stage)}. Stages can be skipped or moved back; every move is kept. Use Resolve to close the case.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field label="New stage" htmlFor="ms-stage">
            <Select value={stage} onValueChange={setStage}>
              <SelectTrigger id="ms-stage"><SelectValue /></SelectTrigger>
              <SelectContent>{options.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Date reached" htmlFor="ms-date"><Input id="ms-date" type="date" value={reachedOn} onChange={(e) => setReachedOn(e.target.value)} /></Field>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!stage || !reachedOn || save.isPending} onClick={() => save.mutate()}>Move</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Resolve — type, text, total paid, then a confirm step. Closes the review task. */
export function ResolveDialog({ open, onOpenChange, legalCase }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [type, setType] = useState("");
  const [text, setText] = useState("");
  const [amount, setAmount] = useState("");
  const [resolvedOn, setResolvedOn] = useState(todayLA());
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { if (open) { setType(""); setText(""); setAmount(""); setResolvedOn(todayLA()); setConfirming(false); } }, [open]);

  const save = useMutation({
    mutationFn: () => resolveCase({ caseId: legalCase.id, resolutionType: type, resolutionText: text, amountPaid: amount, resolvedOn }),
    onSuccess: () => {
      invalidateLawsuitQueries(qc, legalCase.id);
      toast({ title: "Case resolved", description: "The review task is closed." });
      onOpenChange(false);
    },
    onError: (e) => toast({ title: "Could not resolve", description: e.message, variant: "destructive" }),
  });
  if (!legalCase) return null;
  const valid = type && amount !== "" && Number(amount) >= 0 && resolvedOn;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Resolve — {legalCase.nickname}</DialogTitle>
          <DialogDescription>Sets the stage to Resolution and closes the weekly review task.</DialogDescription>
        </DialogHeader>
        {!confirming ? (
          <div className="space-y-3">
            <Field label="Resolution type *" htmlFor="rs-type">
              <Select value={type} onValueChange={setType}>
                <SelectTrigger id="rs-type"><SelectValue placeholder="Choose…" /></SelectTrigger>
                <SelectContent>{RESOLUTION_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Resolution" htmlFor="rs-text"><Textarea id="rs-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Total amount paid *" htmlFor="rs-amt"><Input id="rs-amt" type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
              <Field label="Resolved on" htmlFor="rs-on"><Input id="rs-on" type="date" value={resolvedOn} onChange={(e) => setResolvedOn(e.target.value)} /></Field>
            </div>
          </div>
        ) : (
          <div className="rounded-md border p-3 text-sm space-y-1">
            <p className="font-medium">Resolve this case?</p>
            <p>Type: {resolutionTypeLabel(type)}</p>
            <p>Total paid: {formatMoney(amount)}</p>
            <p>Resolved on: {resolvedOn}</p>
            <p className="text-muted-foreground">The review task closes. Updates can no longer be logged.</p>
          </div>
        )}
        <DialogFooter className="gap-2">
          {!confirming ? (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button disabled={!valid} onClick={() => setConfirming(true)}>Continue</Button>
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
