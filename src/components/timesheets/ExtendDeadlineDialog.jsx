import React, { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AlertTriangle, CalendarClock, Loader2 } from 'lucide-react';
import * as api from '@/lib/timesheetsData';
import {
  ALREADY_PAID_WARNING, MAX_DAYS_OUT, PLAN_TEXT, RESULT_TEXT,
  defaultDeadlineLocal, laLocalToIso, isoToLaLocal, validateExtend, periodWarning, planWillWrite,
  previewExtend, extendLinks,
} from '@/lib/timesheetLinkExtend';

// Extend deadline — three steps, nothing written until the last one.
//   1. form     pick the new deadline (Pacific) and write a reason
//   2. preview  the database says, row by row, what it WOULD do (read-only RPC)
//   3. result   what it DID
// No email is sent from here at any step. See lib/timesheetLinkExtend.js.
export default function ExtendDeadlineDialog({ assignmentIds, onClose, onDone }) {
  const [step, setStep] = useState('form');
  const [deadline, setDeadline] = useState(() => defaultDeadlineLocal());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [preview, setPreview] = useState([]);
  const [results, setResults] = useState([]);

  const deadlineIso = laLocalToIso(deadline);
  const invalid = validateExtend({ deadlineLocal: deadline, reason, count: assignmentIds.length });
  const nowMs = Date.now();
  const minLocal = isoToLaLocal(nowMs);
  const maxLocal = isoToLaLocal(nowMs + MAX_DAYS_OUT * 86_400_000);

  // Any edit to the inputs sends the person back to the form, so a preview can
  // never be confirmed for a date or reason other than the one it showed.
  useEffect(() => { if (step === 'preview') setStep('form'); }, [deadline, reason]); // eslint-disable-line react-hooks/exhaustive-deps

  // A link already valid past the new deadline is left alone (never shortened).
  const isShorter = (r) => r.plan === 'extend' && r.old_valid_until && deadlineIso
    && new Date(r.old_valid_until) >= new Date(deadlineIso);
  const willWrite = useMemo(
    () => preview.filter((r) => planWillWrite(r.plan) && !isShorter(r)).length,
    [preview, deadlineIso], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const runPreview = async () => {
    setBusy(true); setError(null);
    try {
      setPreview(await previewExtend(assignmentIds));
      setStep('preview');
    } catch (e) { setError(String(e?.message || e)); }
    finally { setBusy(false); }
  };

  const confirm = async () => {
    // Re-validate at the moment of the write: the clock moved since the form.
    const again = validateExtend({ deadlineLocal: deadline, reason, count: assignmentIds.length });
    if (again) { setError(again); setStep('form'); return; }
    setBusy(true); setError(null);
    try {
      setResults(await extendLinks(assignmentIds, deadlineIso, reason));
      setStep('result');
      onDone?.();
    } catch (e) { setError(String(e?.message || e)); }
    finally { setBusy(false); }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><CalendarClock className="w-5 h-5" />Extend deadline</DialogTitle>
          <DialogDescription>
            {assignmentIds.length} shift{assignmentIds.length === 1 ? '' : 's'} selected. This changes how long the caregiver’s link works.
            It does <b>not</b> email anyone — use <b>Resend link</b> afterwards to send it.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-sm text-red-800 dark:text-red-200">{error}</div>
        )}

        {step !== 'result' && (
          <div className="grid gap-3 sm:grid-cols-[220px_1fr]">
            <div className="space-y-1">
              <Label htmlFor="extend-deadline">New deadline (Pacific)</Label>
              <Input id="extend-deadline" type="datetime-local" value={deadline} min={minLocal} max={maxLocal}
                onChange={(e) => setDeadline(e.target.value)} disabled={busy} />
              <p className="text-xs text-muted-foreground">Up to {MAX_DAYS_OUT} days from now.</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="extend-reason">Reason (required)</Label>
              <Textarea id="extend-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy}
                placeholder="e.g. Resent link on 10/02 was born expired; caregiver called to say it would not open." />
            </div>
          </div>
        )}

        {step === 'preview' && (
          <div className="space-y-2">
            <p className="text-sm">
              Preview — nothing has been changed yet. <b>{willWrite}</b> of {preview.length} shift{preview.length === 1 ? '' : 's'} will be changed;
              the rest are skipped. New deadline: <b>{api.fmtLockAt(deadlineIso)}</b>.
            </p>
            <div className="rounded-md border border-border overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Caregiver</TableHead>
                    <TableHead>Shift</TableHead>
                    <TableHead>Home</TableHead>
                    <TableHead>Old expiry</TableHead>
                    <TableHead>New expiry</TableHead>
                    <TableHead>Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.map((r) => {
                    const writes = planWillWrite(r.plan);
                    const periodNote = writes && !isShorter(r) ? periodWarning(r, deadlineIso) : null;
                    const shorter = isShorter(r);
                    return (
                      <TableRow key={r.assignment_id}>
                        <TableCell className="font-medium align-top">{r.caregiver_name || '—'}</TableCell>
                        <TableCell className="align-top whitespace-nowrap">{r.service_date ? api.fmtDate(r.service_date) : '—'}</TableCell>
                        <TableCell className="align-top">{r.facility_name || '—'}</TableCell>
                        <TableCell className="align-top whitespace-nowrap">{r.old_valid_until ? api.fmtDayTime(r.old_valid_until) : (r.plan === 'create' ? 'No link' : '—')}</TableCell>
                        <TableCell className="align-top whitespace-nowrap">{writes && !shorter ? api.fmtDayTime(deadlineIso) : 'Unchanged'}</TableCell>
                        <TableCell className="align-top">
                          <div className={writes && !shorter ? 'text-foreground' : 'text-muted-foreground'}>
                            {shorter ? 'Skip — already valid past that date' : PLAN_TEXT[r.plan] || r.plan}
                          </div>
                          {writes && !shorter && r.paid_this_period && (
                            <div className="mt-1 flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300">
                              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                              <span>{ALREADY_PAID_WARNING}</span>
                            </div>
                          )}
                          {periodNote && (
                            <div className="mt-1 flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300">
                              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                              <span>{periodNote}</span>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        {step === 'result' && (
          <div className="space-y-2">
            <p className="text-sm">
              Done. <b>{results.filter((r) => r.result === 'extended' || r.result === 'created').length}</b> of {results.length} changed.
              No email was sent — use <b>Resend link</b> on a row to email the caregiver the working link.
            </p>
            <div className="rounded-md border border-border overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Caregiver</TableHead>
                    <TableHead>Shift</TableHead>
                    <TableHead>Result</TableHead>
                    <TableHead>Old expiry</TableHead>
                    <TableHead>New expiry</TableHead>
                    <TableHead>Note</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {results.map((r) => (
                    <TableRow key={r.assignment_id}>
                      <TableCell className="font-medium align-top">{r.caregiver_name || '—'}</TableCell>
                      <TableCell className="align-top whitespace-nowrap">{r.service_date ? api.fmtDate(r.service_date) : '—'}</TableCell>
                      <TableCell className="align-top">{RESULT_TEXT[r.result] || r.result}</TableCell>
                      <TableCell className="align-top whitespace-nowrap">{r.old_valid_until ? api.fmtDayTime(r.old_valid_until) : '—'}</TableCell>
                      <TableCell className="align-top whitespace-nowrap">{r.new_valid_until ? api.fmtDayTime(r.new_valid_until) : '—'}</TableCell>
                      <TableCell className="align-top text-xs text-muted-foreground">
                        {r.message}
                        {r.new_valid_until && r.paid_this_period && <div className="mt-1 text-amber-800 dark:text-amber-300">{ALREADY_PAID_WARNING}</div>}
                        {r.new_valid_until && periodWarning(r, r.new_valid_until) && <div className="mt-1 text-amber-800 dark:text-amber-300">{periodWarning(r, r.new_valid_until)}</div>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        <DialogFooter>
          {step === 'result' ? (
            <Button onClick={onClose}>Close</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              {step === 'form' && (
                <Button onClick={runPreview} disabled={busy || !!invalid} title={invalid || undefined}>
                  {busy && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Preview
                </Button>
              )}
              {step === 'preview' && (
                <Button onClick={confirm} disabled={busy || !!invalid || willWrite === 0}>
                  {busy && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Confirm — extend {willWrite} shift{willWrite === 1 ? '' : 's'}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
        {step === 'form' && invalid && reason && <p className="text-xs text-muted-foreground text-right">{invalid}</p>}
      </DialogContent>
    </Dialog>
  );
}
