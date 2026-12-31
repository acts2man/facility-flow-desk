import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle, CheckCircle2, HeartHandshake, Info } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import { PayDialog, VendorDialog } from "@/components/placement/PlacementPayDialogs";
import { CompanyPaymentMethods } from "@/components/placement/CompanyPaymentMethods";
import ReviewWindowControl from "@/components/placement/ReviewWindowControl";
import { fetchFirstWeekFlags } from "@/lib/placementFirstWeekApi";
import { flagsByPayout, homeCheckBadge, homeCheckPayWarning } from "@/lib/placementFirstWeek";
import {
  fetchPlacementOverview, confirmPlacementCancelled, restorePlacementPayout, recheckPlacementPayout,
  setCompanyItemState, saveCompanyTerms, markFeePaid, unmarkFeePaid, repriceFee,
} from "@/lib/placementPayoutsApi";
import {
  COMPANY_STATES_NEEDING_AMOUNT, COMPANY_TERMS_PROMPT, PAID_OUTSIDE_NOTE, agingLabel, companyStateLabel,
  daysLabel, feeReasonText, feeStateLabel, flagReasonLabel, groupPayouts, needsReviewReason, needsTermsPrompt, noteBlocksSubmit, noteRequired, termsConflictText,
  nextCompanyState, previousCompanyState, ruleLabel, snapshotSourceLabel, summarizePayouts,
  CHECK_REGISTER_PATH, homeLine, indexPayments, mechanismLabel, paidSummary, paymentKey, paymentSummaryText,
} from "@/lib/placementPayouts";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const fmtDay = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—");
const QUERY_KEY = ["placement-payouts-overview"];

// ── Placement Payouts ────────────────────────────────────────────────────────
// What is owed for each placement, and to whom, and (Phase B) the payment itself.
// A Ready line (Mike Her / Jose Aranda) or an outside-company row is paid one at a
// time through record_placement_payout: a dry-run preview, then Confirm. The
// amount always comes from the placement row, never from this page. Mike Her is
// an OWNER DRAW (a Check Register entry only, not a 1099 payment); Jose Aranda
// and the outside companies are contractor payments. The placement fee below is
// still a manual "paid outside the CRM" marker.
// Opening the page runs the database sync (placement_payout_overview), which
// creates records the triggers missed (new placements only), flags early
// leavers, and stamps a placement fee once active billing profiles exist.
//
// Doubly gated like the rest of the Payroll group: PAYROLL_PATHS + this guard,
// and every function re-checks can_run_payout() inside Postgres.
export default function PlacementPayouts() {
  return (
    <PayrollAccessGuard>
      <PlacementPayoutsContent />
    </PayrollAccessGuard>
  );
}

function PlacementPayoutsContent() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [noteDialog, setNoteDialog] = useState(null);     // { kind: 'confirm'|'restore'|'unpay', row }
  const [companyDialog, setCompanyDialog] = useState(null); // { item, target }
  const [termsDialog, setTermsDialog] = useState(null);   // { company }
  const [payTarget, setPayTarget] = useState(null);         // { kind, id, payee, amount, mechanism }
  const [vendorDialog, setVendorDialog] = useState(null);   // { company }

  const overviewQ = useQuery({ queryKey: QUERY_KEY, queryFn: fetchPlacementOverview, retry: 1 });
  const data = overviewQ.data || null;
  const payouts = useMemo(() => data?.payouts || [], [data]);
  const pay = useMemo(() => indexPayments(data?.payments), [data]);
  const summary = useMemo(() => summarizePayouts(payouts, data?.payments), [payouts, data]);
  const paid = useMemo(() => paidSummary(data?.payments), [data]);
  const groups = useMemo(() => groupPayouts(payouts), [payouts]);
  // The home's first-week check per payout. A flag only: nothing here holds or changes a payout.
  const flagsQ = useQuery({ queryKey: ["placement-first-week-flags"], queryFn: fetchFirstWeekFlags, retry: false });
  const homeChecks = useMemo(() => flagsByPayout(flagsQ.data), [flagsQ.data]);
  const termsByKey = useMemo(
    () => Object.fromEntries((data?.company_terms || []).map((t) => [String(t.company_name).trim().toLowerCase(), t])),
    [data],
  );

  const refresh = () => qc.invalidateQueries({ queryKey: QUERY_KEY });
  const onError = (err) => toast({ title: "Could not save", description: err?.message || String(err), variant: "destructive" });
  const done = (title) => () => { toast({ title }); refresh(); };

  const recheckM = useMutation({ mutationFn: (id) => recheckPlacementPayout(id), onSuccess: (r) => {
    toast({ title: r?.status === "active" ? "Rechecked: amount now set" : "Rechecked: still needs review", description: "Read from the lead card." });
    refresh();
  }, onError });
  const feePaidM = useMutation({ mutationFn: ({ id, note }) => markFeePaid(id, note), onSuccess: done("Marked paid (outside the CRM)"), onError });
  const repriceM = useMutation({
    mutationFn: ({ id, note }) => repriceFee(id, note),
    onSuccess: (r) => {
      toast({
        title: "Re-priced from the active profiles",
        description: `Fee ${r?.old_fee != null ? USD.format(Number(r.old_fee)) : "?"} -> ${r?.new_fee != null ? USD.format(Number(r.new_fee)) : "?"}. Old and new are in the audit log.`,
      });
      refresh();
    },
    onError,
  });
  const feeUnpaidM = useMutation({ mutationFn: ({ id, note }) => unmarkFeePaid(id, note), onSuccess: done("Reopened"), onError });
  const decideM = useMutation({
    mutationFn: ({ kind, id, note }) => (kind === "confirm" ? confirmPlacementCancelled(id, note) : restorePlacementPayout(id, note)),
    onSuccess: (_r, v) => { toast({ title: v.kind === "confirm" ? "Confirmed cancelled" : "Restored" }); refresh(); },
    onError,
  });

  const loading = overviewQ.isLoading;
  const missing = overviewQ.error?.missing;
  const noLink = data?.placed_without_resident_or_move_in;

  return (
    <div className="p-4 md:p-6 space-y-5 max-w-5xl" data-testid="placement-payouts">
      <div>
        <h1 className="text-xl font-semibold flex items-center gap-2"><HeartHandshake className="w-5 h-5 text-sky-700" />Placement Payouts</h1>
        <p className="text-sm text-muted-foreground">
          What is owed for each placement that moved in on or after Nov 1, 2026. A Ready line is paid with its Pay button, one placement at a time; the placement fee further down is still a manual marker.
        </p>
        <ReviewWindowControl />
      </div>

      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {overviewQ.isError && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 flex items-start gap-2" role="alert" data-testid="overview-error">
          <AlertTriangle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
          <div className="text-xs text-red-800 flex-1">
            <span className="font-semibold">{missing ? "Placement payouts are not turned on in the database yet." : "Could not load placement payouts."}</span>{" "}
            {overviewQ.error?.message}
          </div>
          <Button size="sm" variant="outline" onClick={() => overviewQ.refetch()} disabled={overviewQ.isFetching}>Retry</Button>
        </div>
      )}

      {noLink && (
        <div className="rounded-lg border bg-muted/30 px-4 py-2 text-xs text-muted-foreground" data-testid="no-link-count">
          <div className="flex items-start gap-2">
            <Info className="w-4 h-4 mt-0.5 shrink-0" />
            <div>
              <span>Placed leads with no resident or no move-in date: <b className="text-foreground">{noLink.all}</b></span>
              {noLink.since_cutoff > 0 || noLink.all > 0 ? <span> ({noLink.since_cutoff} placed since Nov 1)</span> : null}
              {(noLink.leads || []).length > 0 && (
                <details className="mt-1">
                  <summary className="cursor-pointer">Show the {Math.min(noLink.leads.length, 25)} most recent</summary>
                  <ul className="mt-1 space-y-0.5">
                    {noLink.leads.map((l) => (
                      <li key={l.lead_id}>
                        <Link className="underline text-primary" to={`/leads/${l.lead_id}`}>{l.lead_name || "Lead"}</Link>
                        {" "}— {l.why}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── 1. Internal agents (Mike Her, Jose Aranda, Cortney Hunley) ───────── */}
      <section className="space-y-3" data-testid="section-mike-jose">
        <h2 className="text-base font-semibold">Internal agents</h2>
        <p className="text-xs text-muted-foreground">
          Move-in through Dec 31, 2026: every placement is a 50/50 pair for Mike Her and Jose Aranda ($250 each with no outside company, $150 each with one).
          Move-in from Jan 1, 2027: the full $500 (or $300 with an outside company) goes to the Senior Advisor on the lead card (Mike Her, Jose Aranda or Cortney Hunley).
          Held until 8 days after move-in. Jose Aranda and Cortney Hunley are 1099 contractor payments by ACH; Mike Her is an owner draw (not a 1099 payment).
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <SummaryTile label="Held" tone="amber" bucket={summary.held} testId="tile-held" />
          <SummaryTile label="Ready" tone="emerald" bucket={summary.ready} testId="tile-ready" />
          <Card data-testid="tile-paid">
            <CardHeader className="pb-1"><CardTitle className="text-sm">Paid</CardTitle></CardHeader>
            <CardContent>
              <div className="text-lg font-semibold">{paid.count} · {USD.format(paid.total)}</div>
              <p className="text-xs text-muted-foreground">
                {Object.keys(paid.byPayee).length ? Object.keys(paid.byPayee).sort().map((n) => `${n} ${USD.format(paid.byPayee[n])}`).join(" · ") : "Recorded payments (live, not voided)."}
              </p>
            </CardContent>
          </Card>
        </div>

        <PayoutGroup title="Ready" rows={groups.ready} testId="group-ready" pay={pay} onPay={setPayTarget} homeChecks={homeChecks} />
        <PayoutGroup title="Held" rows={groups.held} testId="group-held" pay={pay} onPay={setPayTarget} homeChecks={homeChecks} />
        {groups.needsReview.length > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50/60" data-testid="group-needs-review">
            <div className="px-3 py-2 text-sm font-semibold text-amber-900">Needs review — no amount until the lead card is fixed ({groups.needsReview.length})</div>
            <div className="divide-y">
              {groups.needsReview.map((p) => (
                <div key={p.id} className="px-3 py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
                  <div className="flex-1 min-w-[12rem]">
                    <ResidentLink p={p} />
                    <div className="text-xs text-amber-900">{needsReviewReason(p)}. Fix it on the lead card, then recheck.</div>
                  </div>
                  <span className="text-xs text-muted-foreground">Move-in {fmtDay(p.move_in_date)}</span>
                  <Button size="sm" variant="outline" asChild><Link to={`/leads/${p.lead_id}`}>Open lead card</Link></Button>
                  <Button size="sm" onClick={() => recheckM.mutate(p.id)} disabled={recheckM.isPending}>Recheck from lead card</Button>
                </div>
              ))}
            </div>
          </div>
        )}
        {!loading && !overviewQ.isError && groups.held.length + groups.ready.length + groups.needsReview.length === 0 && (
          <p className="text-sm text-muted-foreground border rounded-lg p-4 text-center">No placement payouts yet.</p>
        )}
      </section>

      {/* ── 2. Cancelled - needs your confirmation ────────────────────────── */}
      <section className="space-y-2" data-testid="section-cancelled">
        <h2 className="text-base font-semibold">Cancelled - needs your confirmation</h2>
        {groups.cancelReview.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nothing is waiting. A record lands here when the resident leaves before the ready date, or the move-in date changes.</p>
        ) : (
          <div className="rounded-lg border border-red-300 bg-red-50/50 divide-y">
            {groups.cancelReview.map((p) => (
              <div key={p.id} className="px-3 py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="cancel-row">
                <div className="flex-1 min-w-[12rem]">
                  <ResidentLink p={p} />
                  <div className="text-xs text-red-800">
                    {flagReasonLabel(p.flag_reason)}
                    {p.flag_reason === "left_before_day_8" && (
                      <> — left {fmtDay(p.flag_leave_date)}, ready date was {fmtDay(p.ready_date)}</>
                    )}
                    {p.flag_reason === "left_date_missing" && (
                      <>
                        {" "}— the resident is {p.resident_status || "discharged"} but no discharge date is entered, so it cannot be paid yet.
                        <b> Enter the discharge date on the resident</b>, then confirm or restore here. Ready date was {fmtDay(p.ready_date)}.
                      </>
                    )}
                  </div>
                </div>
                <span className="text-sm">{p.total_amount != null ? USD.format(Number(p.total_amount)) : "no amount"}</span>
                {pay.payoutHasPayment.has(p.id) ? (
                  <div className="basis-full text-xs font-medium text-red-800" data-testid="cancel-has-payment">
                    A payment is recorded for this placement. Void it on the <Link className="underline" to={CHECK_REGISTER_PATH}>Check Register</Link> before confirming or restoring.
                  </div>
                ) : null}
                <Button size="sm" variant="destructive" disabled={pay.payoutHasPayment.has(p.id)} onClick={() => setNoteDialog({ kind: "confirm", row: p })}>Confirm cancelled</Button>
                <Button size="sm" variant="outline" disabled={pay.payoutHasPayment.has(p.id)} onClick={() => setNoteDialog({ kind: "restore", row: p })}>Restore</Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ── 3. Outside companies ──────────────────────────────────────────── */}
      <section className="space-y-2" data-testid="section-companies">
        <h2 className="text-base font-semibold">Outside companies</h2>
        <p className="text-xs text-muted-foreground">
          One row per placement that came through an outside company. Choose the company's vendor, move the row to Ready to pay, then press Pay (after the placement's ready date).
          "Mark paid outside the CRM" is a manual marker — {PAID_OUTSIDE_NOTE} — and a row marked that way cannot be paid here.
        </p>
        {(data?.company_items || []).length === 0 && !loading && (
          <p className="text-sm text-muted-foreground border rounded-lg p-4 text-center">No outside-company rows.</p>
        )}
        <div className="space-y-2">
          {(data?.company_items || []).map((it) => {
            const next = nextCompanyState(it.state);
            const prev = previousCompanyState(it.state);
            const saved = termsByKey[String(it.company_name).trim().toLowerCase()];
            const pinfo = pay.itemById[it.id];
            const linked = !!pinfo?.check_register_id;
            return (
              <div key={it.id} className="rounded-lg border px-3 py-2 text-sm space-y-1" data-testid="company-row">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <div className="flex-1 min-w-[12rem]">
                    <span className="font-medium">{it.company_name}</span>
                    <span className="text-muted-foreground"> · {it.resident_name}</span>
                    {it.payout_status === "cancel_review" && <Badge className="ml-2 bg-red-100 text-red-700 text-[10px]">Placement flagged</Badge>}
                    <HomeCheckBadge flag={homeChecks[it.payout_id]} />
                  </div>
                  <Badge className={it.state === "paid" ? "bg-emerald-100 text-emerald-700" : "bg-sky-100 text-sky-800"}>{companyStateLabel(it.state)}</Badge>
                  <span className="text-xs text-muted-foreground">{it.state === "paid" ? `Paid ${fmtDay(it.paid_on)}` : agingLabel(it.days_in_state)}</span>
                  <span className="w-24 text-right">{it.amount != null ? USD.format(Number(it.amount)) : <span className="text-amber-700">no amount</span>}</span>
                </div>
                {needsTermsPrompt(it) && (
                  <div className="text-xs text-amber-800" data-testid="terms-prompt">{COMPANY_TERMS_PROMPT}</div>
                )}
                {it.state === "needs_terms" && it.lead_fee_type === "other" && it.lead_fee_amount != null && (
                  <div className="text-xs text-muted-foreground">Lead card says a specific amount: {USD.format(Number(it.lead_fee_amount))}.</div>
                )}
                {termsConflictText(it) && (
                  <div className="text-xs font-medium text-amber-800" data-testid="terms-conflict">{termsConflictText(it)}. Neither was changed; set the amount yourself.</div>
                )}
                {saved && (
                  <div className="text-xs text-muted-foreground">
                    Saved terms: {saved.amount_basis === "fixed" && saved.default_amount != null ? `${USD.format(Number(saved.default_amount))} each` : saved.amount_basis === "per_agreement" ? "as per agreement" : "no amount"}
                    {saved.terms_note ? ` · ${saved.terms_note}` : ""}{saved.due_note ? ` · ${saved.due_note}` : ""}{saved.contact ? ` · ${saved.contact}` : ""}
                  </div>
                )}
                {(it.state !== "paid" || linked) && <div className="text-xs" data-testid="company-vendor">
                  {pinfo?.vendor_name
                    ? <span>Vendor: <b>{pinfo.vendor_name}</b></span>
                    : <span className="text-amber-800">No vendor chosen yet — needed to pay this company.</span>}
                  {!linked && <Button size="sm" variant="ghost" onClick={() => setVendorDialog({ company: it.company_name })}>{pinfo?.vendor_name ? "Change vendor" : "Choose vendor"}</Button>}
                </div>}
                {pinfo && (it.state !== "paid" || linked) && (
                  <div className="text-xs text-muted-foreground" data-testid="company-home">Home: {homeLine(pinfo.home)}</div>
                )}
                {linked ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-700" data-testid="company-paid">
                    <CheckCircle2 className="w-3 h-3" />
                    Paid {paymentSummaryText(pinfo.payment, fmtDay)} ·{" "}
                    <Link className="underline" to={CHECK_REGISTER_PATH}>Check Register</Link>
                    <span className="text-muted-foreground">To change it, void the payment there.</span>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {pinfo && !pinfo.blocker && (
                      <Button size="sm" data-testid="company-pay-btn" onClick={() => setPayTarget({ kind: "company_item", id: it.id, company: it.company_name, payee: pinfo.vendor_name || it.company_name, amount: pinfo.amount, mechanism: "contractor", home: pinfo.home || null, homeCheckWarning: homeCheckPayWarning(homeChecks[it.payout_id]) })}>Pay…</Button>
                    )}
                    {next && <Button size="sm" variant={pinfo && !pinfo.blocker ? "outline" : "default"} onClick={() => setCompanyDialog({ item: it, target: next })}>
                      {next === "paid" ? "Mark paid outside the CRM" : `Move to ${companyStateLabel(next)}`}
                    </Button>}
                    {prev && <Button size="sm" variant="outline" onClick={() => setCompanyDialog({ item: it, target: prev })}>Back to {companyStateLabel(prev)}</Button>}
                    <Button size="sm" variant="ghost" onClick={() => setCompanyDialog({ item: it, target: it.state })}>Edit amount / note</Button>
                    <Button size="sm" variant="ghost" onClick={() => setTermsDialog({ company: it.company_name })}>{saved ? "Edit saved terms" : "Save terms for this company"}</Button>
                    {pinfo?.blocker && it.state === "ready_to_pay" && <span className="text-xs text-amber-800" data-testid="company-blocker">{pinfo.blocker}</span>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* ── 4. Placement fee queue ────────────────────────────────────────── */}
      <section className="space-y-2" data-testid="section-fees">
        <h2 className="text-base font-semibold">Placement fees (home pays Sacramento Senior Placement LLC)</h2>
        <p className="text-xs text-muted-foreground">
          In-house homes owe 50% of the resident's combined monthly rate, fixed once when active billing profiles first exist.
          Bed lease and room &amp; board homes have no rule yet: no amount and no direction is assumed.
        </p>
        {(data?.fee_items || []).length === 0 && (data?.fee_waiting_for_home || []).length === 0 && !loading && (
          <p className="text-sm text-muted-foreground border rounded-lg p-4 text-center">No placement fees.</p>
        )}
        <div className="space-y-2">
          {(data?.fee_items || []).map((f) => (
            <div key={f.id} className="rounded-lg border px-3 py-2 text-sm space-y-1" data-testid="fee-row">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="flex-1 min-w-[12rem]">
                  <span className="font-medium">{f.resident_name}</span>
                  <span className="text-muted-foreground"> · #{f.home_number} {String(f.facility_name || "").replace(/^#\d+\s*/, "")}</span>
                  {f.payout_status === "cancel_review" && <Badge className="ml-2 bg-red-100 text-red-700 text-[10px]">Placement flagged</Badge>}
                </div>
                <Badge className={f.state === "paid" ? "bg-emerald-100 text-emerald-700" : f.state === "owed" ? "bg-sky-100 text-sky-800" : "bg-amber-100 text-amber-800"}>{feeStateLabel(f.state)}</Badge>
                <span className="text-xs text-muted-foreground">{f.state === "paid" ? `Paid ${fmtDay(f.paid_on)}` : agingLabel(f.days_in_state)}</span>
                <span className="w-24 text-right">{f.fee_amount != null ? USD.format(Number(f.fee_amount)) : <span className="text-muted-foreground">no amount</span>}</span>
              </div>
              {f.facility_type === "main" ? (
                <div className="text-xs text-muted-foreground">
                  {f.payer_llc_name || f.payer_llc_id} owes {f.payee_llc_name || f.payee_llc_id}.
                  {feeReasonText(f) && <span data-testid="fee-reason"> {feeReasonText(f)}</span>}
                  {f.rate_total != null && ` Combined monthly rate ${USD.format(Number(f.rate_total))} × 50%.`}
                  {f.repriced_at && ` Re-priced ${fmtDay(f.repriced_at)}.`}
                </div>
              ) : (
                <div className="text-xs text-amber-800">
                  {f.facility_type === "bed_lease" ? "Bed lease" : f.facility_type === "room_and_board" ? "Room and board" : "This"} home: terms still to be worked out. No amount, and no direction (who owes whom), is assumed.
                </div>
              )}
              {Array.isArray(f.breakdown) && f.breakdown.length > 0 && (
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">Profile breakdown ({f.breakdown.length})</summary>
                  <ul className="mt-1 space-y-0.5">
                    {f.breakdown.map((b) => (
                      <li key={b.profile_id}>{b.payer_name || "Profile"} · {b.rate_type || "?"} · {b.rate_amount != null ? USD.format(Number(b.rate_amount)) : "no rate"}{b.is_primary ? " · primary" : ""}</li>
                    ))}
                  </ul>
                </details>
              )}
              {f.state === "owed" && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setNoteDialog({ kind: "feepaid", row: f })}>Mark paid outside the CRM</Button>
                  <Button size="sm" variant="outline" onClick={() => setNoteDialog({ kind: "reprice", row: f })}>Re-price from active profiles</Button>
                </div>
              )}
              {f.state === "paid" && (
                <div className="flex items-center gap-2 text-xs text-emerald-700">
                  <CheckCircle2 className="w-3 h-3" /> {PAID_OUTSIDE_NOTE}
                  <Button size="sm" variant="ghost" onClick={() => setNoteDialog({ kind: "unpay", row: f })}>Reopen</Button>
                </div>
              )}
            </div>
          ))}
          {(data?.fee_waiting_for_home || []).map((w) => (
            <div key={w.payout_id} className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground" data-testid="fee-waiting-home">
              {w.resident_name} · waiting for a home assignment (move-in {fmtDay(w.move_in_date)})
            </div>
          ))}
        </div>
      </section>

      <NoteDialog
        state={noteDialog}
        onClose={() => setNoteDialog(null)}
        onSubmit={(note) => {
          const { kind, row } = noteDialog;
          if (kind === "confirm" || kind === "restore") decideM.mutate({ kind, id: row.id, note });
          else if (kind === "feepaid") feePaidM.mutate({ id: row.id, note });
          else if (kind === "unpay") feeUnpaidM.mutate({ id: row.id, note });
          else if (kind === "reprice") repriceM.mutate({ id: row.id, note });
          setNoteDialog(null);
        }}
      />
      <CompanyDialog
        state={companyDialog}
        onClose={() => setCompanyDialog(null)}
        onDone={() => { setCompanyDialog(null); refresh(); toast({ title: "Saved" }); }}
        onError={onError}
      />
      <PayDialog
        target={payTarget}
        onClose={() => setPayTarget(null)}
        onPaid={(r) => {
          setPayTarget(null);
          toast({
            title: `Recorded: ${r?.payee_name || "payment"} ${r?.amount != null ? USD.format(Number(r.amount)) : ""}`,
            description: r?.mechanism === "owner_draw" ? "Owner draw entered on the Check Register. No 1099 payment was created." : "Check Register entry and payment recorded.",
          });
          refresh();
        }}
      />
      <VendorDialog
        state={vendorDialog}
        currentName={vendorDialog ? pay.itemById && Object.values(pay.itemById).find((x) => x.company_name === vendorDialog.company)?.vendor_name : null}
        onClose={() => setVendorDialog(null)}
        onDone={() => { setVendorDialog(null); refresh(); toast({ title: "Vendor saved", description: "New payments to this company use it." }); }}
        onError={onError}
      />
      <TermsDialog
        state={termsDialog}
        existing={termsDialog ? termsByKey[String(termsDialog.company).trim().toLowerCase()] : null}
        onClose={() => setTermsDialog(null)}
        onDone={() => { setTermsDialog(null); refresh(); toast({ title: "Terms saved", description: "New placements for this company will prefill them." }); }}
        onError={onError}
      />
    </div>
  );
}

const BADGE_TONE = {
  red: "bg-red-100 text-red-700", amber: "bg-amber-100 text-amber-800",
  green: "bg-emerald-100 text-emerald-700", grey: "bg-muted text-muted-foreground",
};
function HomeCheckBadge({ flag }) {
  const b = homeCheckBadge(flag);
  if (!b) return null;
  return <Badge className={`ml-2 text-[10px] ${BADGE_TONE[b.tone]}`} data-testid="home-check-badge">{b.text}</Badge>;
}

function ResidentLink({ p }) {
  return (
    <span>
      <Link className="font-medium underline-offset-2 hover:underline" to={`/residents/${p.resident_id}`}>{p.resident_name || "Resident"}</Link>
    </span>
  );
}

function SummaryTile({ label, tone, bucket, testId }) {
  const names = Object.keys(bucket.byPayee).sort();
  return (
    <Card data-testid={testId} className={tone === "amber" ? "border-amber-200" : "border-emerald-200"}>
      <CardHeader className="pb-1"><CardTitle className="text-sm">{label}</CardTitle></CardHeader>
      <CardContent>
        <div className="text-lg font-semibold">{bucket.count} · {USD.format(bucket.total)}</div>
        {names.length > 0 && <div className="text-xs text-muted-foreground">{names.map((n) => `${n} ${USD.format(bucket.byPayee[n])}`).join(" · ")}</div>}
      </CardContent>
    </Card>
  );
}

function PayoutGroup({ title, rows, testId, pay, onPay, homeChecks = {} }) {
  if (!rows.length) return null;
  return (
    <div className="rounded-lg border" data-testid={testId}>
      <div className="px-3 py-2 text-sm font-semibold bg-muted/40">{title} ({rows.length})</div>
      <div className="divide-y">
        {rows.map((p) => (
          <div key={p.id} className="px-3 py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="payout-row">
            <div className="flex-1 min-w-[12rem]">
              <ResidentLink p={p} />
              <HomeCheckBadge flag={homeChecks[p.id]} />
              <div className="text-xs text-muted-foreground">
                {ruleLabel(p)}{snapshotSourceLabel(p) ? ` · source ${snapshotSourceLabel(p)}` : ""}
              </div>
            </div>
            <div className="text-xs text-muted-foreground">
              Moved in {fmtDay(p.move_in_date)} · {p.phase === "held" ? `ready ${fmtDay(p.ready_date)} (${daysLabel(p.days_until_ready)})` : `ready since ${fmtDay(p.ready_date)}`}
            </div>
            <div className="text-sm text-right space-y-1">
              {(p.lines || []).map((l) => {
                const info = pay?.lineByKey?.[paymentKey(p.id, l.payee)];
                const isDraw = info?.mechanism === "owner_draw";
                return (
                  <div key={l.payee} className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1" data-testid="line-row">
                    <span>{l.payee} {USD.format(Number(l.amount))}</span>
                    {isDraw && <Badge className="bg-violet-100 text-violet-800 text-[10px]" title={mechanismLabel("owner_draw")}>Owner draw</Badge>}
                    {info?.check_register_id ? (
                      <span className="text-xs text-emerald-700" data-testid="line-paid">
                        Paid {paymentSummaryText(info.payment, fmtDay)} ·{" "}
                        <Link className="underline" to={CHECK_REGISTER_PATH}>Check Register</Link>
                      </span>
                    ) : p.phase === "ready" && info && !info.blocker ? (
                      <Button size="sm" data-testid="line-pay-btn" onClick={() => onPay({ kind: "line", id: info.line_id, payee: l.payee, amount: info.amount, mechanism: info.mechanism, homeCheckWarning: homeCheckPayWarning(homeChecks[p.id]) })}>Pay</Button>
                    ) : p.phase === "ready" && info?.blocker ? (
                      <span className="text-xs text-amber-800" data-testid="line-blocker">{info.blocker}</span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const NOTE_COPY = {
  confirm: { title: "Confirm cancelled", button: "Confirm cancelled", help: "No payout will be made for this placement. This is logged with your name and the time." },
  restore: { title: "Restore this payout", button: "Restore", help: "The payout goes back to Held / Ready. The same facts will not flag it again. Logged with your name and the time." },
  feepaid: { title: "Mark paid outside the CRM", button: "Mark paid", help: `This only marks the row — ${PAID_OUTSIDE_NOTE}.` },
  unpay: { title: "Reopen this fee", button: "Reopen", help: "Puts the fee back to Owed." },
  reprice: { title: "Re-price from active profiles", button: "Re-price", help: "Reads the active billing profiles again with the same counting rules. Refused if a counted profile is not set up, if two share a payer type, or if the fee is already Paid. The old and new amounts are logged with your note." },
};

export function NoteDialog({ state, onClose, onSubmit }) {
  const [note, setNote] = useState("");
  const copy = state ? NOTE_COPY[state.kind] : null;
  return (
    <Dialog open={!!state} onOpenChange={(v) => { if (!v) { setNote(""); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{copy?.title}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">{state?.row?.resident_name} — {copy?.help}</p>
        <div className="space-y-1">
          <Label className="text-xs">{noteRequired(state?.kind) ? "Note — required (why is it being re-priced?)" : "Note (optional)"}</Label>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} data-testid="note-input" />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => { setNote(""); onClose(); }}>Cancel</Button>
          <Button data-testid="note-submit" disabled={noteBlocksSubmit(state?.kind, note)} onClick={() => { const n = note; setNote(""); onSubmit(n); }}>{copy?.button}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CompanyDialog({ state, onClose, onDone, onError }) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const item = state?.item;
  const target = state?.target;
  React.useEffect(() => { setAmount(item?.amount != null ? String(item.amount) : ""); setNote(""); }, [item?.id, target]);
  const needsAmount = COMPANY_STATES_NEEDING_AMOUNT.includes(target);
  const m = useMutation({ mutationFn: () => setCompanyItemState(item.id, target, amount, note), onSuccess: onDone, onError });
  // A row marked Paid by hand can only be reopened with a note (the database requires it too).
  const reopening = item?.state === "paid" && target !== "paid";
  const blocked = (needsAmount && (amount === "" || Number(amount) < 0)) || (reopening && !note.trim());
  return (
    <Dialog open={!!state} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{item?.company_name} · {companyStateLabel(target)}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">
          {item?.resident_name}.{target === "paid" ? ` This only marks the row — ${PAID_OUTSIDE_NOTE}.` : ""}
        </p>
        <div className="space-y-1">
          <Label className="text-xs">Amount owed ($){needsAmount ? " — required" : ""}</Label>
          <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">{reopening ? "Note — required (why is this row being reopened?)" : "Note (optional)"}</Label>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={blocked || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TermsDialog({ state, existing, onClose, onDone, onError }) {
  const [form, setForm] = useState({ amount_basis: "", default_amount: "", terms_note: "", due_note: "", contact: "" });
  const company = state?.company;
  React.useEffect(() => {
    setForm({
      amount_basis: existing?.amount_basis || "", default_amount: existing?.default_amount != null ? String(existing.default_amount) : "",
      terms_note: existing?.terms_note || "", due_note: existing?.due_note || "", contact: existing?.contact || "",
    });
  }, [company, existing]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const m = useMutation({ mutationFn: () => saveCompanyTerms({ company, ...form }), onSuccess: onDone, onError });
  return (
    <Dialog open={!!state} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Saved terms · {company}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label className="text-xs">How the amount works</Label>
            <select className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm" value={form.amount_basis} onChange={set("amount_basis")}>
              <option value="">Not known yet</option>
              <option value="fixed">Fixed amount per placement</option>
              <option value="per_agreement">As per agreement (ask each time)</option>
            </select>
          </div>
          {form.amount_basis === "fixed" && (
            <div className="space-y-1"><Label className="text-xs">Amount per placement ($)</Label>
              <Input type="number" min="0" step="0.01" value={form.default_amount} onChange={set("default_amount")} /></div>
          )}
          <div className="space-y-1"><Label className="text-xs">Terms</Label><Input value={form.terms_note} onChange={set("terms_note")} /></div>
          <div className="space-y-1"><Label className="text-xs">When they are paid</Label><Input value={form.due_note} onChange={set("due_note")} /></div>
          <div className="space-y-1"><Label className="text-xs">Contact</Label><Input value={form.contact} onChange={set("contact")} /></div>
          {company && <CompanyPaymentMethods company={company} editable />}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Save terms"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
