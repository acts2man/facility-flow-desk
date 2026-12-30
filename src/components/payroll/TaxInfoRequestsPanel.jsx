import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Link2, Copy, Ban, ShieldAlert } from "lucide-react";
import { missingItems, reachLabel } from "@/lib/taxInfoRequests";
import {
  fetchTaxInfoMissing, createTaxInfoLink, revokeTaxInfoLink, fetchTaxInfoReviews, decideTaxInfoReview,
} from "@/lib/taxInfoRequestsApi";
import { PIN_ERROR_TEXT } from "@/lib/form1099FilingApi";

// ── Missing tax info (on the 1099 Filing page) ──────────────────────────────
// Lists everyone who needs a 1099 for the year and is still missing a tax ID,
// legal name, address or W-9, and lets the office make a one-time W-9 link for
// each. NOTHING IS SENT FROM HERE: the link is shown once to copy and pass on
// by hand. Held submissions (they disagree with what is on file) wait in the
// review list and change nothing until someone with the PIN applies them.
const fmtDate = (ts) => (ts ? new Date(ts).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" }) : "");

export default function TaxInfoRequestsPanel({ year }) {
  const qc = useQueryClient();
  const missingQ = useQuery({ queryKey: ["tax-info-missing", year], queryFn: () => fetchTaxInfoMissing(year) });
  const reviewQ = useQuery({ queryKey: ["tax-info-reviews"], queryFn: fetchTaxInfoReviews });
  const [showAll, setShowAll] = useState(false);
  const [madeLink, setMadeLink] = useState(null); // { name, url, expires_at }
  const [deciding, setDeciding] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [rowError, setRowError] = useState("");

  const rows = missingQ.data || [];
  const missing = useMemo(() => rows.filter((r) => !r.complete), [rows]);
  const noContact = missing.filter((r) => !r.has_phone && !r.has_email && !r.has_login);
  const shown = showAll ? rows : missing;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["tax-info-missing"] });
    qc.invalidateQueries({ queryKey: ["tax-info-reviews"] });
  };

  async function makeLink(r) {
    setRowError("");
    if (r.link_id && !window.confirm("This person already has an open link. Making a new one closes the old one. Continue?")) return;
    setBusyId(r.vendor_id);
    try {
      const res = await createTaxInfoLink(r.vendor_id);
      if (!res?.ok) throw new Error(res?.error || "Could not make the link.");
      setMadeLink({ name: r.payee_name, url: `${window.location.origin}${res.path}`, expires_at: res.expires_at });
      refresh();
    } catch (e) {
      setRowError(e.message);
    } finally {
      setBusyId(null);
    }
  }

  async function revoke(r) {
    if (!window.confirm(`Close the open link for ${r.payee_name}?`)) return;
    setBusyId(r.vendor_id);
    try {
      await revokeTaxInfoLink(r.link_id);
      refresh();
    } catch (e) {
      setRowError(e.message);
    } finally {
      setBusyId(null);
    }
  }

  const reviews = reviewQ.data || [];

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          <Link2 className="w-4 h-4 text-indigo-600" /> Missing tax info — {year}
        </CardTitle>
        <p className="text-xs text-gray-500">
          {missingQ.isLoading ? "Loading…" : `${missing.length} of ${rows.length} people who need a 1099 are still missing something.`}
          {" "}Make a W-9 link and pass it on yourself; the CRM does not send it. The person confirms their last name before the form opens, and nothing on file is shown to them.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {missingQ.error ? <p className="text-sm text-rose-700">Could not load the list: {missingQ.error.message}</p> : null}
        {rowError ? <p className="text-sm text-rose-700">{rowError}</p> : null}
        {noContact.length > 0 ? (
          <p className="text-xs text-amber-700">
            {noContact.length} {noContact.length === 1 ? "person has" : "people have"} no phone, email or login on file. Hand them a paper W-9.
          </p>
        ) : null}

        {reviews.length > 0 ? (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-800 flex items-center gap-1">
              <ShieldAlert className="w-4 h-4" /> Waiting for review ({reviews.length}): these disagree with what is on file and changed nothing
            </p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Payee</TableHead><TableHead>Name on the form</TableHead><TableHead>Tax ID</TableHead>
                  <TableHead>Why held</TableHead><TableHead>Received</TableHead><TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {reviews.map((v) => (
                  <TableRow key={v.submission_id}>
                    <TableCell>{v.payee_name}</TableCell>
                    <TableCell>{v.legal_name}</TableCell>
                    <TableCell className="text-xs">
                      {String(v.tax_id_type || "").toUpperCase()} ••{v.new_last4}
                      {v.on_file_last4 ? <span className="text-gray-500"> (on file ••{v.on_file_last4})</span> : null}
                    </TableCell>
                    <TableCell className="text-xs">{v.review_reason}</TableCell>
                    <TableCell className="text-xs">{fmtDate(v.created_at)}{v.link_made_by ? <div className="text-gray-500">link by {v.link_made_by}</div> : null}</TableCell>
                    <TableCell><Button size="sm" variant="outline" onClick={() => setDeciding(v)}>Review</Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}

        <div className="flex justify-end">
          <Button size="sm" variant="ghost" onClick={() => setShowAll((s) => !s)}>{showAll ? "Show only missing" : "Show everyone"}</Button>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Payee</TableHead><TableHead>Missing</TableHead><TableHead>Reach</TableHead>
              <TableHead>Link</TableHead><TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.length === 0 && !missingQ.isLoading ? (
              <TableRow><TableCell colSpan={5} className="text-center py-6 text-gray-400">Nobody is missing tax info for {year}.</TableCell></TableRow>
            ) : shown.map((r) => {
              const need = missingItems(r);
              return (
                <TableRow key={r.vendor_id}>
                  <TableCell className="text-sm">{r.payee_name}{r.staff_id ? null : <Badge variant="outline" className="ml-2 text-[10px]">vendor</Badge>}</TableCell>
                  <TableCell className="text-xs">{need.length ? need.join(", ") : <span className="text-emerald-700">Complete</span>}</TableCell>
                  <TableCell className="text-xs">{reachLabel(r)}</TableCell>
                  <TableCell className="text-xs">
                    {r.pending_review ? <Badge className="bg-amber-100 text-amber-800">Waiting for review</Badge>
                      : r.link_id ? <>Open since {fmtDate(r.link_created_at)}{r.link_opened_at ? ", opened" : ", not opened"}</>
                      : r.last_submitted_at ? <>Sent back {fmtDate(r.last_submitted_at)}</> : "None"}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    {!r.complete ? (
                      <Button size="sm" variant="outline" disabled={busyId === r.vendor_id} onClick={() => makeLink(r)}>
                        {r.link_id ? "New link" : "Make link"}
                      </Button>
                    ) : null}
                    {r.link_id ? (
                      <Button size="sm" variant="ghost" disabled={busyId === r.vendor_id} onClick={() => revoke(r)} title="Close link">
                        <Ban className="w-4 h-4" />
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>

      <Dialog open={!!madeLink} onOpenChange={(o) => !o && setMadeLink(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>W-9 link for {madeLink?.name}</DialogTitle>
            <DialogDescription>
              Copy it now: it is shown only once. It works one time, until {fmtDate(madeLink?.expires_at)}. Send it to this person only.
            </DialogDescription>
          </DialogHeader>
          <Input readOnly value={madeLink?.url || ""} onFocus={(e) => e.target.select()} />
          <DialogFooter>
            <Button onClick={() => navigator.clipboard?.writeText(madeLink?.url || "")}><Copy className="w-4 h-4 mr-1" /> Copy link</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ReviewDialog submission={deciding} onClose={() => setDeciding(null)} onDone={() => { setDeciding(null); refresh(); }} />
    </Card>
  );
}

const REVIEW_ERROR_TEXT = {
  ...PIN_ERROR_TEXT,
  not_waiting: "This one was already decided.",
  note_required: "Say why it is rejected (a few words).",
  changed_since: "The tax info on file changed after this was sent. Check it again, then reject this one and make a new link if needed.",
};

function ReviewDialog({ submission, onClose, onDone }) {
  const [pin, setPin] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function decide(apply) {
    setErr("");
    setBusy(true);
    try {
      const res = await decideTaxInfoReview({ submissionId: submission.submission_id, apply, pin, note });
      if (res?.ok) {
        setPin(""); setNote("");
        onDone();
      } else {
        setErr(REVIEW_ERROR_TEXT[res?.error] || res?.error || "Could not save.");
      }
    } catch (e) {
      setErr(e.code === "42501" ? "Your role cannot apply tax ID changes." : e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={!!submission} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Review tax info from {submission?.payee_name}</DialogTitle>
          <DialogDescription>
            {submission?.review_reason}. Apply replaces the tax ID, legal name and address on file with the ones on this form.
            Call the person on a number the office already has (not one from this form). Ask them to say the last 4 digits of their tax ID and check they match ••{submission?.new_last4}. Never read the digits out to them.
          </DialogDescription>
        </DialogHeader>
        <Input type="password" inputMode="numeric" maxLength={6} placeholder="Your 6-digit PIN" value={pin} onChange={(e) => setPin(e.target.value)} />
        <Input placeholder="Note (required to reject)" value={note} onChange={(e) => setNote(e.target.value)} />
        {err ? <p className="text-sm text-rose-700">{err}</p> : null}
        <DialogFooter>
          <Button variant="outline" disabled={busy || pin.length !== 6} onClick={() => decide(false)}>Reject</Button>
          <Button disabled={busy || pin.length !== 6} onClick={() => decide(true)}>Apply</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
