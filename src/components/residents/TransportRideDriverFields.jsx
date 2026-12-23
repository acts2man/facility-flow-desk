import React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { calcRideTotalForDriver } from "@/lib/transportRidePricing";
import { driverRateSummary, overtimeSummary, YES, NO, hasSpecialPayer, payerLabel } from "@/lib/transportRides";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function YesNo({ id, value, onChange }) {
  return (
    <div className="mt-1 grid grid-cols-2 gap-2" role="radiogroup" aria-labelledby={id}>
      {[[YES, "Yes"], [NO, "No"]].map(([v, label]) => (
        <Button key={v} type="button" size="sm" variant={value === v ? "default" : "outline"}
          role="radio" aria-checked={value === v} onClick={() => onChange(v)}>
          {label}
        </Button>
      ))}
    </div>
  );
}

/**
 * Driver section of the ride form: driver (listed or written in), the driver's
 * calculated rate (hours, wheelchair, extra mileage), and two separate
 * answers: are we paying this driver (and how much), and are we charging the
 * resident (and how much). What we pay goes to Transportation Payouts only;
 * what we charge goes to the PNI back bill only. The database prices and
 * stores; the preview here uses the same formula (transportRidePricing.js).
 */
export default function TransportRideDriverFields({ form, setForm, drivers, driver, editing = null }) {
  const set = (patch) => setForm(f => ({ ...f, ...patch }));
  const writeIn = !!driver?.is_write_in;
  // A written-in driver has no rate of their own: the preview prices extras only.
  const preview = driver ? calcRideTotalForDriver(driver, writeIn ? { ...form, driver_other_rate: 0 } : form) : null;
  const special = hasSpecialPayer(editing, form);

  return (
    <div className="rounded-lg border border-sky-200 bg-sky-50/40 p-3 space-y-3">
      <div>
        <Label>Driver *</Label>
        <Select value={form.driver_id || ""}
          onValueChange={v => {
            const next = drivers.find(d => d.id === v);
            const nextPreview = next && !next.is_write_in ? calcRideTotalForDriver(next, form) : null;
            set({
              driver_id: v,
              // Fields that do not apply to the newly chosen driver are cleared.
              wheelchair: next?.wheelchair_addon != null ? form.wheelchair : false,
              driver_other_name: next?.is_write_in ? form.driver_other_name : "",
              // A listed driver starts as paid at their rate; a written-in one must be answered.
              pay_driver: next?.is_write_in ? form.pay_driver : (form.pay_driver || YES),
              pay_amount: next?.is_write_in ? form.pay_amount : (nextPreview != null ? String(nextPreview) : form.pay_amount),
            });
          }}>
          <SelectTrigger className="mt-1"><SelectValue placeholder="Select driver..." /></SelectTrigger>
          <SelectContent>
            {drivers.map(d => <SelectItem key={d.id} value={d.id}>{d.display_name}</SelectItem>)}
          </SelectContent>
        </Select>
        {driver && (
          <p className="text-[11px] text-muted-foreground mt-1">
            {driverRateSummary(driver)}
            {driver.notes && !driver.is_write_in && /unsure|confirm/i.test(driver.notes) ? " (rate to be confirmed)" : ""}
          </p>
        )}
      </div>

      {writeIn && (
        <div>
          <Label>Driver name *</Label>
          <Input className="mt-1" value={form.driver_other_name}
            onChange={e => set({ driver_other_name: e.target.value })} placeholder="Full name or company (e.g. a caregiver)" />
        </div>
      )}

      {driver && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Total hours</Label>
              <Input className="mt-1" type="number" min="0" step="0.25" value={form.total_hours}
                onChange={e => set({ total_hours: e.target.value })} placeholder="e.g. 3.5" />
              {!writeIn && <p className="text-[11px] text-muted-foreground mt-1">{overtimeSummary(driver)}</p>}
            </div>
            {driver.wheelchair_addon != null && (
              <div className="flex items-start gap-2 pt-6">
                <Checkbox id="ride-wheelchair" checked={!!form.wheelchair}
                  onCheckedChange={v => set({ wheelchair: !!v })} />
                <Label htmlFor="ride-wheelchair" className="text-sm font-normal leading-tight">
                  Wheelchair (+{USD.format(Number(driver.wheelchair_addon))})
                </Label>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Checkbox id="ride-extra-mileage" checked={!!form.extra_mileage}
                onCheckedChange={v => set({ extra_mileage: !!v, extra_mileage_amount: v ? form.extra_mileage_amount : "" })} />
              <Label htmlFor="ride-extra-mileage" className="text-sm font-normal">Extra mileage</Label>
            </div>
            {form.extra_mileage && (
              <div className="pl-6">
                <Label className="text-xs">Additional amount we agreed to pay *</Label>
                <Input className="mt-1 w-40" type="number" min="0" step="0.01" value={form.extra_mileage_amount}
                  onChange={e => set({ extra_mileage_amount: e.target.value })} placeholder="0.00" />
              </div>
            )}
          </div>

          {special ? (
            <p className="rounded border bg-white p-2 text-xs text-muted-foreground">
              This ride's payer is set to <span className="font-medium text-foreground">{payerLabel(editing)}</span>, so
              driver pay and resident charge are left as they are.{" "}
              <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs"
                onClick={() => set({ manage_money: true, pay_driver: "", pay_amount: "", charge_resident: "", charge_amount: "" })}>
                Answer the pay and charge questions instead
              </Button>
            </p>
          ) : (
            <>
              <div className="rounded border bg-white p-2 space-y-2">
                <Label id="ride-pay-q">Are we paying this driver? *</Label>
                <YesNo id="ride-pay-q" value={form.pay_driver}
                  onChange={v => set({ pay_driver: v, pay_amount: v === YES ? (form.pay_amount || (!writeIn && preview != null ? String(preview) : "")) : "" })} />
                {form.pay_driver === YES && (
                  <div>
                    <Label className="text-xs">Amount we pay the driver *</Label>
                    <div className="flex items-center gap-2">
                      <Input className="mt-1 w-36" type="number" min="0" step="0.01" value={form.pay_amount}
                        onChange={e => set({ pay_amount: e.target.value })} placeholder="0.00" />
                      {!writeIn && preview != null && !sameMoney(form.pay_amount, preview) && (
                        <Button type="button" variant="link" size="sm" className="h-7 px-1 text-xs"
                          onClick={() => set({ pay_amount: String(preview) })}>
                          Use calculated rate {USD.format(preview)}
                        </Button>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-1">Goes to Transportation Payouts and the driver's 1099 payout history.</p>
                  </div>
                )}
                {form.pay_driver === NO && (
                  <p className="text-[11px] text-muted-foreground">Nobody is paid (for example an overseer or in-house staff). The ride never shows on Transportation Payouts.</p>
                )}
              </div>

              <div className="rounded border bg-white p-2 space-y-2">
                <Label id="ride-charge-q">Are we charging the resident? *</Label>
                <YesNo id="ride-charge-q" value={form.charge_resident}
                  onChange={v => set({ charge_resident: v, charge_amount: v === YES ? form.charge_amount : "" })} />
                {form.charge_resident === YES && (
                  <div>
                    <Label className="text-xs">Amount we charge the resident *</Label>
                    <div className="flex items-center gap-2">
                      <Input className="mt-1 w-36" type="number" min="0" step="0.01" value={form.charge_amount}
                        onChange={e => set({ charge_amount: e.target.value })} placeholder="0.00" />
                      {!writeIn && preview != null && !sameMoney(form.charge_amount, preview) && (
                        <Button type="button" variant="link" size="sm" className="h-7 px-1 text-xs"
                          onClick={() => set({ charge_amount: String(preview) })}>
                          Use calculated rate {USD.format(preview)}
                        </Button>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-1">Goes to the resident's PNI back bill only. It does not change what the driver is paid.
                      Typed amounts stay as typed when hours, mileage or wheelchair change.</p>
                  </div>
                )}
                {form.charge_resident === NO && (
                  <p className="text-[11px] text-muted-foreground">The company covers the ride. No PNI charge.</p>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function sameMoney(a, b) {
  if (a === "" || a == null || b == null) return false;
  return Math.round(Number(a) * 100) === Math.round(Number(b) * 100);
}
