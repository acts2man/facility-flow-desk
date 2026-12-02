import React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { calcRideTotalForDriver } from "@/lib/transportRidePricing";
import { driverRateSummary, overtimeSummary, DRIVER_PAY_OUTSIDE, DRIVER_PAY_OVERSEER, DRIVER_PAY_INHOUSE } from "@/lib/transportRides";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/**
 * Driver section of the ride form: driver, rate, hours, wheelchair (only for a
 * driver with a wheelchair add-on), extra mileage, and the auto-calculated
 * total with a manual override. The total shown here is a preview from the
 * same formula the database uses (transportRidePricing.js); the database
 * computes the stored total on save.
 */
export default function TransportRideDriverFields({ form, setForm, drivers, driver }) {
  const set = (patch) => setForm(f => ({ ...f, ...patch }));
  const preview = calcRideTotalForDriver(driver, form);

  return (
    <div className="rounded-lg border border-sky-200 bg-sky-50/40 p-3 space-y-3">
      <div>
        <Label>Driver *</Label>
        <Select value={form.driver_id || ""}
          onValueChange={v => {
            const next = drivers.find(d => d.id === v);
            set({
              driver_id: v,
              // Fields that do not apply to the newly chosen driver are cleared.
              wheelchair: next?.wheelchair_addon != null ? form.wheelchair : false,
              driver_other_name: next?.is_write_in ? form.driver_other_name : "",
              driver_other_rate: next?.is_write_in ? form.driver_other_rate : "",
              driver_pay_mode: next?.is_write_in ? form.driver_pay_mode : DRIVER_PAY_OUTSIDE,
              driver_pay_amount: next?.is_write_in ? form.driver_pay_amount : "",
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

      {driver?.is_write_in && (
        <div className="space-y-3">
          <div>
            <Label>Who drove? *</Label>
            <div className="mt-1 space-y-1.5">
              {[
                [DRIVER_PAY_OUTSIDE, "An outside company or driver", "We pay them the agreed amount."],
                [DRIVER_PAY_OVERSEER, "Our overseer or staff member", "We pay them an amount you set (paid as 1099)."],
                [DRIVER_PAY_INHOUSE, "Family or in-house, no extra pay", "Nobody is paid. The resident is still charged if the ride is billed back to them."],
              ].map(([val, label, hint]) => (
                <label key={val} className="flex items-start gap-2 text-sm cursor-pointer">
                  <input type="radio" name="driver-pay-mode" className="mt-1" checked={form.driver_pay_mode === val}
                    onChange={() => set({ driver_pay_mode: val, driver_pay_amount: val === DRIVER_PAY_OVERSEER ? form.driver_pay_amount : "" })} />
                  <span>{label}<span className="block text-[11px] text-muted-foreground">{hint}</span></span>
                </label>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>{form.driver_pay_mode === DRIVER_PAY_INHOUSE ? "Who drove (name) *" : "Driver name *"}</Label>
              <Input className="mt-1" value={form.driver_other_name}
                onChange={e => set({ driver_other_name: e.target.value })} placeholder="Full name or company" />
            </div>
            <div>
              <Label>{form.driver_pay_mode === DRIVER_PAY_OUTSIDE ? "Agreed amount *" : "Amount resident is charged *"}</Label>
              <Input className="mt-1" type="number" min="0" step="0.01" value={form.driver_other_rate}
                onChange={e => set({ driver_other_rate: e.target.value })} placeholder="0.00" />
            </div>
          </div>
          {form.driver_pay_mode === DRIVER_PAY_OVERSEER && (
            <div>
              <Label>Amount we pay them *</Label>
              <Input className="mt-1 w-40" type="number" min="0" step="0.01" value={form.driver_pay_amount}
                onChange={e => set({ driver_pay_amount: e.target.value })} placeholder="0.00" />
            </div>
          )}
        </div>
      )}

      {driver && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Total hours</Label>
              <Input className="mt-1" type="number" min="0" step="0.25" value={form.total_hours}
                onChange={e => set({ total_hours: e.target.value })} placeholder="e.g. 3.5" />
              <p className="text-[11px] text-muted-foreground mt-1">{overtimeSummary(driver)}</p>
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

          <div className="rounded border bg-white p-2 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Calculated total</span>
              <span className={`text-sm font-semibold ${form.override_on ? "line-through text-muted-foreground" : ""}`}>
                {preview == null ? "—" : USD.format(preview)}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="ride-override" checked={!!form.override_on}
                onCheckedChange={v => set({ override_on: !!v, override_total: v ? (form.override_total || (preview ?? "")) : "" })} />
              <Label htmlFor="ride-override" className="text-sm font-normal">Override total</Label>
              {form.override_on && (
                <Input className="h-8 w-32 ml-auto" type="number" min="0" step="0.01" value={form.override_total}
                  onChange={e => set({ override_total: e.target.value })} />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
