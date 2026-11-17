import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { Ambulance, AlertTriangle, CalendarClock, CheckCircle2, Info } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import RecordTransportPayoutDialog from "@/components/transportation/RecordTransportPayoutDialog";
import TransportPaidPayouts, { PAID_PAYOUTS_QUERY_KEY } from "@/components/transportation/TransportPaidPayouts";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { filterAll } from "@/lib/paginatedFetch";
import { getLlcs } from "@/lib/paymentsData";
import { llcNamer, overrideMap, overrideExplanation } from "@/lib/paymentDecisions";
import { OverrideNote } from "@/components/payments/PaymentContextNotes";
import { todayLA } from "@/lib/dateLA";
import { buildPayoutPreview, ridePayingLlc } from "@/lib/transportPayouts";
import { fetchDriverPayInfo } from "@/lib/transportPayoutsApi";
import { rideCategoryLabel, rideDriverName, payerLabel } from "@/lib/transportRides";
import { fetchVendor1099Ytd, fetchPayeeNames, yearOf } from "@/lib/vendor1099";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const fmtDay = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

// ── Transportation payouts ───────────────────────────────────────────────────
// A plain "due now" list, built when the page opens — no scheduler. A ride shows
// as soon as its appointment date is today or earlier (src/lib/transportPayouts.js);
// there are no pay periods or pay-on dates on this page.
// Only LLC-paid and Resident/RP-backbilled rides appear; MotiveCare and
// "pays the company directly" rides are logged on the resident but never paid
// here. One preview per PAYING company, each driver with their rides and totals,
// and a Record Payment per paying company per driver (record_transport_payout()).
//
// Paying company = the driver's paying-company override (staff.payout_llc_override
// through vendor.staff_id, the same override payroll honors), else the ride's own
// company. The ride's llc_id stays the COST company: a ride booked to another
// company says "booked to <company>" and its cost lands on the resident's home.
// The override and staff link come from public.transport_driver_pay_info() (a
// SECURITY DEFINER lookup), never from the finance-only vendor table. If that
// lookup FAILS the page says so in red, keeps Record Payment off, and offers a
// Retry; it never quietly falls back to the old grouping. Only when the function
// does not exist yet (migration 20261117002022 not live) does it group by the
// ride's own company, with a plain note, exactly as before.
//
// Doubly gated like the rest of the Payroll group: PAYROLL_PATHS + this guard,
// and can_run_payout() re-checks inside the RPC.
export default function TransportationPayouts() {
  return (
    <PayrollAccessGuard>
      <TransportationPayoutsContent />
    </PayrollAccessGuard>
  );
}

function TransportationPayoutsContent() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();
  const [recording, setRecording] = useState(null);
  // "Due now" is the working list; "Paid" is the read-only history of payouts.
  // ?tab=paid opens the Paid tab directly.
  const [tab, setTab] = useState(() => {
    try { return new URLSearchParams(window.location.search).get("tab") === "paid" ? "paid" : "due"; } catch { return "due"; }
  });

  // Unpaid / no-payer rides of every age, plus paid rides of the last ~4
  // months so "already paid" lines still show next to their driver.
  const paidSince = useMemo(() => {
    const d = new Date(`${today}T12:00:00`);
    d.setMonth(d.getMonth() - 4);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
  }, [today]);

  const ridesQ = useQuery({
    queryKey: ["transport-payout-rides", paidSince],
    queryFn: async () => {
      const [open, paid] = await Promise.all([
        filterAll("ResidentTransportation", { payout_status: { $in: ["unpaid", "payer_not_set"] } }, "appointment_date"),
        filterAll("ResidentTransportation", { payout_status: "paid", appointment_date: { $gte: paidSince } }, "appointment_date"),
      ]);
      return [...open, ...paid];
    },
  });
  const driversQ = useQuery({ queryKey: ["transport-drivers"], queryFn: () => base44.entities.TransportDriver.list("sort_order") });
  const llcsQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs });

  const rides = useMemo(() => ridesQ.data || [], [ridesQ.data]);
  const residentIds = useMemo(() => [...new Set(rides.map((r) => r.resident_id).filter(Boolean))], [rides]);
  const residentsQ = useQuery({
    queryKey: ["transport-payout-residents", residentIds.join(",")],
    queryFn: () => base44.entities.Resident.filter({ id: { $in: residentIds } }),
    enabled: residentIds.length > 0,
  });

  // Phase 5: each driver's calendar-year total (live; same math as the 1099 report).
  const thisYear = yearOf(today);
  const driverVendorIds = useMemo(
    () => [...new Set((driversQ.data || []).map((d) => d.vendor_id).filter(Boolean))].sort(),
    [driversQ.data],
  );
  const ytdQ = useQuery({
    queryKey: ["vendor-1099-ytd", thisYear, driverVendorIds.join(",")],
    queryFn: () => fetchVendor1099Ytd(thisYear, driverVendorIds),
    enabled: driverVendorIds.length > 0,
  });
  const ytdByVendor = ytdQ.data || {};
  // Who the check is actually written to (the vendor on file), which can differ
  // from the driver's label — e.g. Compass is paid to the vendor with the tax ID.
  const rideVendorIds = useMemo(() => [...new Set(rides.map((r) => r.vendor_id).filter(Boolean))].sort(), [rides]);
  const payeeQ = useQuery({
    queryKey: ["transport-payee-names", rideVendorIds.join(",")],
    queryFn: () => fetchPayeeNames(rideVendorIds),
    enabled: rideVendorIds.length > 0,
  });
  const payeeNames = payeeQ.data || {};
  // Each driver's staff link and paying-company override. Not quiet: see payInfoBlocked.
  const payInfoQ = useQuery({
    queryKey: ["transport-driver-pay-info", rideVendorIds.join(",")],
    queryFn: () => fetchDriverPayInfo(rideVendorIds),
    enabled: rideVendorIds.length > 0,
    retry: 1,
    staleTime: 60 * 1000,
  });
  const payInfoLive = payInfoQ.data?.live !== false;
  const overrides = useMemo(() => overrideMap(payInfoQ.data?.overrides || []), [payInfoQ.data]);
  const staffByVendor = useMemo(() => payInfoQ.data?.staffByVendor || {}, [payInfoQ.data]);
  // While the lookup is loading or has failed the grouping could be wrong, so no
  // payment can be started from this screen (the database would refuse a wrong one).
  const payInfoBlocked = payInfoQ.isLoading || payInfoQ.isError;

  const driversById = useMemo(() => Object.fromEntries((driversQ.data || []).map((d) => [d.id, d])), [driversQ.data]);
  const residentName = useMemo(() => {
    const m = new Map((residentsQ.data || []).map((r) => [r.id, `${r.first_name || ""} ${r.last_name || ""}`.trim()]));
    return (id) => m.get(id) || "Resident";
  }, [residentsQ.data]);
  const llcName = useMemo(() => llcNamer(llcsQ.data || []), [llcsQ.data]);

  const preview = useMemo(
    () => buildPayoutPreview(rides, today, (r) => rideDriverName(r, driversById), (r) => ridePayingLlc(r, overrides, staffByVendor)),
    [rides, today, driversById, overrides, staffByVendor],
  );

  const onRecorded = (result) => {
    qc.invalidateQueries({ queryKey: ["transport-payout-rides"] });
    qc.invalidateQueries({ queryKey: ["transportation-appointments"] });
    qc.invalidateQueries({ queryKey: ["vendor-1099-ytd"] });
    qc.invalidateQueries({ queryKey: PAID_PAYOUTS_QUERY_KEY });
    const warnings = (result?.warnings || []).join(" ");
    toast({
      title: `Payment recorded — ${USD.format(Number(result?.amount || 0))} to ${result?.payee_name || "the driver"} for ${result?.ride_count} ride${result?.ride_count === 1 ? "" : "s"}`,
      description: `Added to the check register (ref ${result?.reference}) and the driver's 1099 ledger.${warnings ? ` ${warnings}` : ""}`,
    });
  };

  const loading = ridesQ.isLoading || driversQ.isLoading;

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-5xl">
      <div>
        <h1 className="text-xl font-semibold flex items-center gap-2"><Ambulance className="w-5 h-5 text-sky-700" />Transportation Payouts</h1>
        <p className="text-sm text-muted-foreground">
          Everything owed for completed rides, listed as soon as the ride happens.
        </p>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="due">Due now</TabsTrigger>
          <TabsTrigger value="paid">Paid</TabsTrigger>
        </TabsList>

        <TabsContent value="due" className="mt-4 space-y-4">
        {ridesQ.error && <p className="text-sm text-destructive">Could not load rides: {ridesQ.error.message}</p>}
        {loading && <p className="text-sm text-muted-foreground">Loading…</p>}

        {payInfoQ.isError && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 flex items-start gap-2" role="alert" data-testid="pay-info-error">
            <AlertTriangle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
            <div className="text-xs text-red-800 flex-1">
              <span className="font-semibold">Could not load the drivers' paying-company settings.</span>{" "}
              Rides may be listed under the wrong company (a driver such as Timoci Nakalevu is always paid by
              one company, whichever home the ride was at). Record Payment is turned off until this loads.
              {payInfoQ.error?.message ? ` (${payInfoQ.error.message})` : ""}
            </div>
            <Button size="sm" variant="outline" onClick={() => payInfoQ.refetch()} disabled={payInfoQ.isFetching}>
              {payInfoQ.isFetching ? "Retrying…" : "Retry"}
            </Button>
          </div>
        )}
        {!payInfoQ.isError && !payInfoLive && (
          <div className="rounded-lg border bg-muted/30 px-4 py-2 text-xs text-muted-foreground flex items-start gap-2" data-testid="pay-info-not-live">
            <Info className="w-4 h-4 mt-0.5 shrink-0" />
            Paying-company settings are not turned on in the database yet, so rides are listed under the company
            that owns the resident's home, as before.
          </div>
        )}

        {preview.payerNotSet.length > 0 && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 flex items-start gap-2" role="alert">
            <AlertTriangle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
            <div className="text-xs text-red-800">
              <span className="font-semibold">{preview.payerNotSet.length} ride{preview.payerNotSet.length === 1 ? " has" : "s have"} no payer set</span>
              {" "}and can't be paid until someone answers "Who is paying?" on the resident's PCP &amp; Transportation tab:{" "}
              {preview.payerNotSet.slice(0, 6).map((r) => `${residentName(r.resident_id)} (${fmtDay(r.appointment_date)})`).join(", ")}
              {preview.payerNotSet.length > 6 ? ", …" : ""}
            </div>
          </div>
        )}

        {preview.upcoming.count > 0 && (
          <div className="rounded-lg border bg-muted/30 px-4 py-2 text-xs text-muted-foreground flex items-center gap-2">
            <CalendarClock className="w-4 h-4 shrink-0" />
            {preview.upcoming.count} ride{preview.upcoming.count === 1 ? "" : "s"} ({USD.format(preview.upcoming.total)}) {preview.upcoming.count === 1 ? "is" : "are"} dated later and appear here the day they happen.
          </div>
        )}

        {!loading && preview.llcs.length === 0 && (
          <p className="text-sm text-muted-foreground border rounded-lg p-6 text-center">No transportation payouts are due right now.</p>
        )}

        {preview.llcs.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-baseline justify-end pt-2">
              <span className="text-sm text-muted-foreground">
                {preview.unpaid_total > 0 ? `${USD.format(preview.unpaid_total)} to pay` : "All paid"}
              </span>
            </div>

            {preview.llcs.map((llc) => (
              <Card key={llc.llc_id || "none"}>
                <CardHeader className="pb-2 flex flex-row items-center justify-between">
                  <CardTitle className="text-sm">{llcName(llc.llc_id) || "No LLC"}</CardTitle>
                  <span className="text-sm">
                    {llc.unpaid_total > 0 && <b>{USD.format(llc.unpaid_total)} unpaid</b>}
                    {llc.paid_total > 0 && <span className="text-muted-foreground ml-2">{USD.format(llc.paid_total)} paid</span>}
                  </span>
                </CardHeader>
                <CardContent className="space-y-4">
                  {llc.drivers.map((d) => (
                    <div key={d.key} className="rounded border">
                      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-muted/40">
                        <div className="text-sm">
                          <span className="font-medium">{d.driver_name}</span>
                          {payeeNames[d.vendor_id] && payeeNames[d.vendor_id] !== d.driver_name && (
                            <span className="ml-1 text-xs text-muted-foreground">(paid to {payeeNames[d.vendor_id]})</span>
                          )}
                          {d.vendor_id && ytdQ.isSuccess && (
                            <span className="ml-2 text-xs text-muted-foreground">
                              {thisYear} paid: {USD.format(Number(ytdByVendor[d.vendor_id]?.ytd_total || 0))}
                            </span>
                          )}
                          {ytdByVendor[d.vendor_id]?.w9_flag && (
                            <Badge className="ml-2 bg-red-100 text-red-700 text-[10px]" title="Paid at least the 1099 threshold this year and no W-9 on file">
                              W-9 needed
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {d.unpaid_total > 0 && <span className="text-sm font-semibold">{USD.format(d.unpaid_total)}</span>}
                          {d.unpaid.length > 0 && (
                            <Button size="sm" disabled={!d.vendor_id || !llc.llc_id || payInfoBlocked}
                              title={!d.vendor_id ? "This driver has no vendor record"
                                : payInfoBlocked ? "Waiting for the drivers' paying-company settings to load" : undefined}
                              onClick={() => setRecording({
                                ...d, llc_id: llc.llc_id, llc_name: llcName(llc.llc_id), payee_name: payeeNames[d.vendor_id] || null,
                                staff_id: staffByVendor[d.vendor_id] || null,
                                // llc_id above is the PAYING company; each ride's own llc_id is the cost company.
                                cost_llc_names: [...new Set(d.unpaid.map((r) => r.llc_id).filter(Boolean))].map(llcName),
                                period_start: d.unpaid[0].appointment_date,
                                period_end: d.unpaid[d.unpaid.length - 1].appointment_date,
                              })}>
                              Record Payment
                            </Button>
                          )}
                        </div>
                      </div>
                      {(() => {
                        const staffId = staffByVendor[d.vendor_id];
                        const text = overrideExplanation({
                          workerName: payeeNames[d.vendor_id] || d.driver_name,
                          overrideLlcId: staffId ? overrides.get(staffId) : null,
                          llcLabelFor: llcName,
                        });
                        return text ? <div className="px-3 py-1.5 border-b"><OverrideNote compact text={text} /></div> : null;
                      })()}
                      <div className="divide-y text-sm">
                        {[...d.unpaid, ...d.paid].map((r) => (
                          <div key={r.id} className="flex items-center gap-3 px-3 py-1.5">
                            <span className="w-14 shrink-0 text-muted-foreground">{fmtDay(r.appointment_date)}</span>
                            <span className="flex-1 truncate">
                              {residentName(r.resident_id)} · {rideCategoryLabel(r)}
                              {r.llc_id && llc.llc_id && r.llc_id !== llc.llc_id && (
                                <span className="ml-2 text-[11px] text-muted-foreground">booked to {llcName(r.llc_id)}</span>
                              )}
                            </span>
                            <span className="text-xs text-muted-foreground shrink-0">{payerLabel(r)}</span>
                            {r.payout_status === "paid"
                              ? <Badge className="bg-emerald-100 text-emerald-700 text-xs"><CheckCircle2 className="w-3 h-3 mr-1" />Paid</Badge>
                              : <Badge className="bg-amber-100 text-amber-800 text-xs">Unpaid</Badge>}
                            <span className="w-20 text-right shrink-0">{USD.format(Number(r.ride_total || 0))}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
        </TabsContent>

        <TabsContent value="paid" className="mt-4">
          <TransportPaidPayouts llcName={llcName} />
        </TabsContent>
      </Tabs>

      <RecordTransportPayoutDialog
        open={!!recording}
        onOpenChange={(v) => { if (!v) setRecording(null); }}
        group={recording}
        residentName={residentName}
        onRecorded={onRecorded}
      />
    </div>
  );
}
