import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { Ambulance, AlertTriangle, CalendarClock, CheckCircle2 } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import RecordTransportPayoutDialog from "@/components/transportation/RecordTransportPayoutDialog";
import { filterAll } from "@/lib/paginatedFetch";
import { getLlcs } from "@/lib/paymentsData";
import { llcNamer } from "@/lib/paymentDecisions";
import { todayLA } from "@/lib/dateLA";
import { buildPayoutPreview } from "@/lib/transportPayouts";
import { rideCategoryLabel, rideDriverName, payerLabel } from "@/lib/transportRides";
import { fetchVendor1099Ytd, fetchPayeeNames, yearOf } from "@/lib/vendor1099";
import { supabase } from "@/lib/supabaseClient";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const fmtDay = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

// ── Transportation payouts ───────────────────────────────────────────────────
// The preview is built when the page opens — no scheduler. Rides on the
// 1st–15th open on the 16th and are paid the 20th; rides on the 16th–end open
// on the 1st and are paid the 5th (src/lib/transportPayouts.js, mirrored by
// public.transport_payout_period). Payout dates follow the APPOINTMENT date.
// Only LLC-paid and Resident/RP-backbilled rides appear; MotiveCare and
// "pays the company directly" rides are logged on the resident but never paid
// here. One preview per PAYING LLC, each driver with their rides and totals,
// and a Record Payment per paying LLC per driver (record_transport_payout()).
// The paying LLC is the driver's staff.payout_llc_override when set (Jim →
// Golden Legacy), else the ride's own LLC; it comes from
// public.transport_payout_rides(), which also names each ride's home (the
// cost stays on that home's books whichever LLC pays).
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

  // Unpaid / no-payer rides of every age, plus paid rides of the last ~4
  // months so a period's "already paid" lines still show next to it.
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

  // Paying LLC + home per ride (server-side, same rule record_transport_payout
  // enforces). Until it loads the preview is not shown, so a ride is never
  // offered under the wrong LLC.
  const rideIds = useMemo(() => rides.map((r) => r.id).sort(), [rides]);
  const payingQ = useQuery({
    queryKey: ["transport-payout-paying", rideIds.join(",")],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("transport_payout_rides", { p_ride_ids: rideIds });
      if (error) throw error;
      return Object.fromEntries((data || []).map((x) => [x.ride_id, x]));
    },
    enabled: rideIds.length > 0,
  });
  const payingByRide = useMemo(() => payingQ.data || {}, [payingQ.data]);
  const rideHome = (r) => payingByRide[r.id]?.home_name || null;

  const driversById = useMemo(() => Object.fromEntries((driversQ.data || []).map((d) => [d.id, d])), [driversQ.data]);
  const residentName = useMemo(() => {
    const m = new Map((residentsQ.data || []).map((r) => [r.id, `${r.first_name || ""} ${r.last_name || ""}`.trim()]));
    return (id) => m.get(id) || "Resident";
  }, [residentsQ.data]);
  const llcName = useMemo(() => llcNamer(llcsQ.data || []), [llcsQ.data]);

  const preview = useMemo(
    () => buildPayoutPreview(
      // If the lookup fails (e.g. the migration has not reached live yet),
      // fall back to each ride's own LLC rather than hide the page;
      // record_transport_payout still refuses a ride paid by another LLC.
      payingQ.isSuccess || payingQ.isError || rides.length === 0 ? rides : [],
      today,
      (r) => rideDriverName(r, driversById),
      (r) => payingByRide[r.id]?.paying_llc_id || r.llc_id || null,
    ),
    [rides, today, driversById, payingQ.isSuccess, payingQ.isError, payingByRide],
  );

  const onRecorded = (result) => {
    qc.invalidateQueries({ queryKey: ["transport-payout-rides"] });
    qc.invalidateQueries({ queryKey: ["transport-payout-paying"] });
    qc.invalidateQueries({ queryKey: ["transportation-appointments"] });
    qc.invalidateQueries({ queryKey: ["vendor-1099-ytd"] });
    const warnings = (result?.warnings || []).join(" ");
    toast({
      title: `Payment recorded — ${USD.format(Number(result?.amount || 0))} to ${result?.payee_name || "the driver"} for ${result?.ride_count} ride${result?.ride_count === 1 ? "" : "s"}`,
      description: `Added to the check register (ref ${result?.reference}) and the driver's 1099 ledger.${warnings ? ` ${warnings}` : ""}`,
    });
  };

  const loading = ridesQ.isLoading || driversQ.isLoading || (rideIds.length > 0 && payingQ.isLoading);

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-5xl">
      <div>
        <h1 className="text-xl font-semibold flex items-center gap-2"><Ambulance className="w-5 h-5 text-sky-700" />Transportation Payouts</h1>
        <p className="text-sm text-muted-foreground">
          Rides on the 1st–15th are paid on the 20th (preview from the 16th). Rides on the 16th–end are paid on the
          5th (preview from the 1st). Only rides the LLC pays the driver for are listed.
        </p>
      </div>

      {ridesQ.error && <p className="text-sm text-destructive">Could not load rides: {ridesQ.error.message}</p>}
      {payingQ.error && (
        <p className="text-sm text-destructive">
          Could not work out which LLC pays each ride ({payingQ.error.message}). Rides are shown under their own LLC;
          a driver who is always paid by another LLC can't be recorded until this loads.
        </p>
      )}
      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}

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

      {preview.upcoming.map((u) => (
        <div key={u.key} className="rounded-lg border bg-muted/30 px-4 py-2 text-xs text-muted-foreground flex items-center gap-2">
          <CalendarClock className="w-4 h-4 shrink-0" />
          {u.count} ride{u.count === 1 ? "" : "s"} ({USD.format(u.total)}) from {fmtDay(u.period_start)}–{fmtDay(u.period_end)}:
          preview opens {fmtDay(u.available_on)}, paid {fmtDay(u.pay_on)}.
        </div>
      ))}

      {!loading && preview.periods.length === 0 && (
        <p className="text-sm text-muted-foreground border rounded-lg p-6 text-center">No transportation payouts are due right now.</p>
      )}

      {preview.periods.map((per) => (
        <div key={per.key} className="space-y-3">
          <div className="flex items-baseline justify-between flex-wrap gap-2 pt-2">
            <h2 className="text-base font-semibold">
              Rides {fmtDay(per.period_start)}–{fmtDay(per.period_end)} · pay on {fmtDay(per.pay_on)}
            </h2>
            <span className="text-sm text-muted-foreground">
              {per.unpaid_total > 0 ? `${USD.format(per.unpaid_total)} to pay` : "All paid"}
            </span>
          </div>

          {per.llcs.map((llc) => (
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
                          <Button size="sm" disabled={!d.vendor_id || !llc.llc_id}
                            title={!d.vendor_id ? "This driver has no vendor record" : undefined}
                            onClick={() => setRecording({
                              ...d, llc_id: llc.llc_id, llc_name: llcName(llc.llc_id), payee_name: payeeNames[d.vendor_id] || null,
                              period_start: per.period_start, period_end: per.period_end, pay_on: per.pay_on,
                            })}>
                            Record Payment
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="divide-y text-sm">
                      {[...d.unpaid, ...d.paid].map((r) => (
                        <div key={r.id} className="flex items-center gap-3 px-3 py-1.5">
                          <span className="w-14 shrink-0 text-muted-foreground">{fmtDay(r.appointment_date)}</span>
                          <span className="flex-1 truncate">
                            {residentName(r.resident_id)} · {rideCategoryLabel(r)}
                            {rideHome(r) && <span className="text-xs text-muted-foreground"> · {rideHome(r)}</span>}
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
      ))}

      <RecordTransportPayoutDialog
        open={!!recording}
        onOpenChange={(v) => { if (!v) setRecording(null); }}
        group={recording}
        residentName={residentName}
        rideHome={rideHome}
        onRecorded={onRecorded}
      />
    </div>
  );
}
