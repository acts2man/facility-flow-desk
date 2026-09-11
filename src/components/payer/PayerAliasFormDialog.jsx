import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { BILLING_RULE_LABELS } from "@/lib/payerRules";

function toCanonical(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

const empty = {
  alias: "", canonical: "", category: "insurance", active: true,
  billing_type: "usage_based",
  prepaid: false,
  proration_allowed: true,
  // Phase 0.6: split move-in vs move-out proration. New fields supersede
  // proration_allowed for catch-up generation. Move-in defaults true (the
  // admission-gap catch-up should fire for nearly all aliases). Move-out
  // defaults false; only insurance payers (ASC, CalAIM, ILS, Kaiser, Alta)
  // refund unused days on early discharge.
  move_in_proration_allowed: true,
  move_out_proration_allowed: false,
  hold_adjustment_type: "none",
  invoice_schedule: "manual",
  billing_period_direction: "forward",
  billing_calculation_method: "manual",
  split_15_50_logic: false,
  pause_logic_type: "none",
  requires_manual_portal_upload: false,
  requires_secondary_profile: false,
  alert_bookkeeping_on_generation: false,
  manual_only: false,
  automation_enabled: false,
  payment_terms_days: 30,
  late_fee_enabled: false,
  late_fee_amount: 100,
  late_fee_days: 5,
  invoice_email: "",
  hold_notification_email: "",
  move_in_notification_email: "",
  portal_url: "",
  portal_label: "",
  portal_notes: "",
  notes: "",
  default_rate: null,
  rate_type: "monthly",
  rate_locked: false,
};

function CheckField({ id, label, checked, onChange, description, disabled }) {
  return (
    <div className={`flex items-start gap-2${disabled ? " opacity-60" : ""}`}>
      <input
        type="checkbox"
        id={id}
        checked={!!checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className="w-4 h-4 mt-0.5"
      />
      <div>
        <Label htmlFor={id} className={`text-sm${disabled ? "" : " cursor-pointer"}`}>{label}</Label>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
    </div>
  );
}

export default function PayerAliasFormDialog({ alias, onClose, onSaved }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState(alias ? { ...empty, ...alias } : { ...empty });
  const [portalUrlError, setPortalUrlError] = useState("");
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  useEffect(() => {
    setForm(alias ? { ...empty, ...alias } : { ...empty });
    setPortalUrlError("");
  }, [alias]);

  // Portal URL must be empty or start with https:// — mirrors the DB CHECK
  // constraint so we fail fast with a clear inline error instead of a raw
  // constraint-violation toast. Trailing/leading whitespace is trimmed.
  const isPortalUrlValid = (v) => {
    const url = (v || "").trim();
    return url === "" || url.startsWith("https://");
  };

  const handleSave = () => {
    if (!isPortalUrlValid(form.portal_url)) {
      setPortalUrlError("Portal URL must start with https://");
      return;
    }
    setPortalUrlError("");
    mutation.mutate();
  };

  const mutation = useMutation({
    mutationFn: () => {
      // Normalize: trim the portal URL, and store empty strings as null so
      // "no portal" rows are truly null (the nullable CHECK columns).
      const payload = {
        ...form,
        portal_url: (form.portal_url || "").trim() || null,
        portal_label: (form.portal_label || "").trim() || null,
        portal_notes: (form.portal_notes || "").trim() || null,
      };
      return alias
        ? base44.entities.PayerAlias.update(alias.id, payload)
        : base44.entities.PayerAlias.create(payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payer-aliases"] });
      toast({ title: alias ? "Payer updated" : "Payer created" });
      onSaved();
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{alias ? `Edit: ${alias.alias}` : "Add Payer Alias"}</DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          {/* Identity */}
          <section>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Identity</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Payer Alias / Display Name *</Label>
                <Input
                  className="mt-1"
                  value={form.alias}
                  onChange={e => { set("alias", e.target.value); if (!alias) set("canonical", toCanonical(e.target.value)); }}
                  placeholder="e.g. MasterCare Recuperative"
                />
              </div>
              <div>
                <Label>Canonical Key *</Label>
                <Input className="mt-1 font-mono text-sm" value={form.canonical} onChange={e => set("canonical", toCanonical(e.target.value))} placeholder="mastercare_recoup" />
                <p className="text-xs text-muted-foreground mt-0.5">Auto-generated — must be unique snake_case</p>
              </div>
              <div>
                <Label>Category</Label>
                <Select value={form.category} onValueChange={v => set("category", v)}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {["insurance", "government", "private", "other"].map(c => (
                      <SelectItem key={c} value={c} className="capitalize">{c}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2 pt-6">
                <input type="checkbox" id="active" checked={!!form.active} onChange={e => set("active", e.target.checked)} className="w-4 h-4" />
                <Label htmlFor="active" className="cursor-pointer">Active</Label>
              </div>
            </div>
          </section>

          {/* Rate Configuration */}
          <section>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Rate Configuration</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Default Rate ($)</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  className="mt-1"
                  value={form.default_rate ?? ""}
                  onChange={e => set("default_rate", e.target.value === "" ? null : parseFloat(e.target.value))}
                  placeholder="e.g. 202.70 or leave blank"
                />
                <p className="text-xs text-muted-foreground mt-0.5">Pre-fills rate in Activation Wizard when this payer is selected</p>
                {form.canonical === "mastercare_recuperative" && (
                  <p className="text-xs text-blue-700 mt-1 font-medium">This rate pre-fills the Activation Wizard Step 2 and all new MC Recuperative billing profiles. Update here when MasterCare changes their rate.</p>
                )}
              </div>
              <div>
                <Label>Rate Type</Label>
                <Select value={form.rate_type || "monthly"} onValueChange={v => set("rate_type", v)}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily">Daily</SelectItem>
                    <SelectItem value="monthly">Monthly</SelectItem>
                    <SelectItem value="flat_period">Flat Period</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="mt-3">
              <CheckField
                id="rate_locked"
                label="Rate Locked"
                checked={!!form.rate_locked}
                onChange={v => set("rate_locked", v)}
                description="When enabled, staff cannot override this rate in the wizard or billing profile form"
              />
            </div>
          </section>

          {/* Billing Rules */}
          <section>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Billing Rules</p>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>Invoice Schedule</Label>
                <Select value={form.invoice_schedule || ""} onValueChange={v => set("invoice_schedule", v)}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(BILLING_RULE_LABELS.invoice_schedule).map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Billing Period Direction</Label>
                <Select value={form.billing_period_direction || ""} onValueChange={v => set("billing_period_direction", v)}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(BILLING_RULE_LABELS.billing_period_direction).map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Calculation Method</Label>
                <Select value={form.billing_calculation_method || ""} onValueChange={v => set("billing_calculation_method", v)}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(BILLING_RULE_LABELS.billing_calculation_method).map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Pause Logic</Label>
                <Select value={form.pause_logic_type || ""} onValueChange={v => set("pause_logic_type", v)}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(BILLING_RULE_LABELS.pause_logic_type).map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Payment Terms (days)</Label>
                <Input type="number" className="mt-1" value={form.payment_terms_days || ""} onChange={e => set("payment_terms_days", parseInt(e.target.value) || 0)} placeholder="30" />
              </div>
            </div>

            {/* Billing Behavior sub-section */}
            <div className="mt-4 pt-4 border-t border-border">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Billing Behavior</p>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <Label>Billing Type</Label>
                  <Select value={form.billing_type || "usage_based"} onValueChange={v => set("billing_type", v)}>
                    <SelectTrigger className="mt-1"><SelectValue placeholder="Select..." /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="calendar_based">calendar_based</SelectItem>
                      <SelectItem value="usage_based">usage_based</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground mt-1">calendar_based = full period invoice (e.g. Private Pay). usage_based = billed by actual days in care (e.g. MasterCare).</p>
                </div>
                <div>
                  <Label>Hold Adjustment Type</Label>
                  <Select value={form.hold_adjustment_type || "none"} onValueChange={v => set("hold_adjustment_type", v)}>
                    <SelectTrigger className="mt-1"><SelectValue placeholder="Select..." /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">none</SelectItem>
                      <SelectItem value="recuperative_rules">recuperative_rules</SelectItem>
                      <SelectItem value="long_term_rules">long_term_rules</SelectItem>
                      <SelectItem value="hospitalization_only">hospitalization_only</SelectItem>
                      <SelectItem value="manual_override">manual_override</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground mt-1">Controls how billing is adjusted when a resident is placed on hold.</p>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3 mt-3">
                <CheckField
                  id="prepaid"
                  label="Prepaid"
                  checked={!!form.prepaid}
                  onChange={v => set("prepaid", v)}
                  description="If enabled, this payer is billed in advance for the upcoming period."
                />
                <CheckField
                  id="proration_allowed"
                  label="Proration Allowed (legacy — DEPRECATED)"
                  checked={form.proration_allowed !== false}
                  onChange={v => set("proration_allowed", v)}
                  description="Legacy field, replaced by Move-In and Move-Out Proration below. Kept for back-compat only; new code does not read it."
                />
                <CheckField
                  id="move_in_proration_allowed"
                  label="Move-In Proration Allowed"
                  checked={form.move_in_proration_allowed !== false}
                  onChange={v => set("move_in_proration_allowed", v)}
                  description="If enabled, generates a prorated admission catch-up invoice covering [start_date → first_period_start − 1] when a resident admits mid-period. Default true; turn OFF only for payers that explicitly forbid admission-gap billing."
                />
                <CheckField
                  id="move_out_proration_allowed"
                  label="Move-Out Proration Allowed (NOT YET IMPLEMENTED)"
                  checked={!!form.move_out_proration_allowed}
                  onChange={v => set("move_out_proration_allowed", v)}
                  disabled
                  description="Not wired into billing yet — NO code reads this flag, so setting it has no effect. Discharge proration is currently driven by billing type / prepaid, and the discharge final invoice is day-count prorated regardless of this box. Disabled to prevent a false sense that toggling it changes billing. Wiring it into the engine is tracked as a follow-up."
                />
              </div>
            </div>
          </section>

          {/* Flags */}
          <section>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Flags & Automation</p>
            <div className="grid grid-cols-3 gap-3">
              <CheckField
                id="split_15_50"
                label="Split 15/50 Rule"
                checked={form.split_15_50_logic}
                onChange={v => set("split_15_50_logic", v)}
                description="100% first 15 days / 50% second 15 days when resident is out (MasterCare ALFT)"
              />
              <CheckField
                id="portal_upload"
                label="Requires Manual Portal Upload"
                checked={form.requires_manual_portal_upload}
                onChange={v => set("requires_manual_portal_upload", v)}
                description="Invoice must be manually submitted to payer portal (e.g. Alta)"
              />
              <CheckField
                id="requires_secondary_profile"
                label="Requires Secondary Profile"
                checked={form.requires_secondary_profile}
                onChange={v => set("requires_secondary_profile", v)}
                description="Residents on this payer typically need a secondary profile (Private Pay Resident's Portion or Charity) to cover the resident's portion."
              />
              <CheckField
                id="alert_bookkeeping"
                label="Alert Bookkeeping on Invoice Generation"
                checked={form.alert_bookkeeping_on_generation}
                onChange={v => set("alert_bookkeeping_on_generation", v)}
                description="Notify bookkeeping team when a new invoice is generated for this payer"
              />
              <CheckField
                id="manual_only"
                label="Manual Only (no automation)"
                checked={form.manual_only}
                onChange={v => set("manual_only", v)}
                description="All invoicing for this payer is fully manual"
              />
              <CheckField
                id="automation_enabled"
                label="Automation Enabled"
                checked={form.automation_enabled}
                onChange={v => set("automation_enabled", v)}
                description="Invoice automation is live for this payer"
              />
            </div>
          </section>

          {/* Contact Emails */}
          <section>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Contact Emails</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Invoice / Billing Email</Label>
                <Input
                  type="email"
                  className="mt-1"
                  value={form.invoice_email || ""}
                  onChange={e => set("invoice_email", e.target.value)}
                  placeholder="billing@payer.com"
                />
                <p className="text-xs text-muted-foreground mt-0.5">Production address — update before go-live. Where invoices are emailed for this payer.</p>
                {form.invoice_email && form.invoice_email.includes("gmail.com") && (
                  <div className="mt-1.5 flex items-start gap-1.5 px-2.5 py-2 bg-amber-50 border border-amber-300 rounded text-xs text-amber-800">
                    <span className="text-base leading-none">⚠️</span>
                    <span>Test email address detected — update to the production billing email (e.g. <strong>billing@mastercareplan.com</strong>) before go-live.</span>
                  </div>
                )}
              </div>
              <div>
                <Label>Hold Notification Email</Label>
                <Input
                  type="email"
                  className="mt-1"
                  value={form.hold_notification_email || ""}
                  onChange={e => set("hold_notification_email", e.target.value)}
                  placeholder="auth@mastercare.com"
                />
                <p className="text-xs text-muted-foreground mt-0.5">Where 48-hour hospitalization and return notifications are sent (MasterCare Recuperative / auth-required payers)</p>
              </div>
              <div>
                <Label>Wrap Packet / Submission Email</Label>
                <Input
                  type="email"
                  className="mt-1"
                  value={form.wrap_packet_submission_email || ""}
                  onChange={e => set("wrap_packet_submission_email", e.target.value)}
                  placeholder="notification@mastercareplan.com"
                />
                <p className="text-xs text-muted-foreground mt-0.5">Email address where wrap packets and submission documents are sent. Used for one-click document submission.</p>
              </div>
              <div>
                <Label>Move-In Notification Email</Label>
                <Input
                  type="email"
                  className="mt-1"
                  value={form.move_in_notification_email || ""}
                  onChange={e => set("move_in_notification_email", e.target.value)}
                  placeholder="notification@mastercareplan.com"
                />
                <p className="text-xs text-muted-foreground mt-0.5">Where move-in notifications with discharge paperwork are sent (MasterCare Recuperative only)</p>
              </div>
              </div>
          </section>

          {/* Billing Portal */}
          <section>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Billing Portal</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Portal URL</Label>
                <Input
                  className={`mt-1 ${portalUrlError ? "border-red-400 focus-visible:ring-red-400" : ""}`}
                  value={form.portal_url || ""}
                  onChange={e => { set("portal_url", e.target.value); if (portalUrlError) setPortalUrlError(""); }}
                  placeholder="https://..."
                />
                {portalUrlError ? (
                  <p className="text-xs text-red-600 mt-0.5">{portalUrlError}</p>
                ) : (
                  <p className="text-xs text-muted-foreground mt-0.5">Must start with https:// (or leave blank).</p>
                )}
                {form.portal_url && form.portal_url.trim().startsWith("https://") && (
                  <a
                    href={form.portal_url.trim()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1.5 inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 hover:underline"
                  >
                    <ExternalLink className="w-3 h-3" />Open portal
                  </a>
                )}
              </div>
              <div>
                <Label>Button Label</Label>
                <Input
                  className="mt-1"
                  value={form.portal_label || ""}
                  onChange={e => set("portal_label", e.target.value)}
                  placeholder="Open Kaiser Portal"
                />
                <p className="text-xs text-muted-foreground mt-0.5">Falls back to the payer alias name if blank.</p>
              </div>
              <div className="col-span-2">
                <Label>Portal Notes</Label>
                <textarea
                  className="w-full mt-1 min-h-[60px] rounded-md border border-input bg-transparent px-3 py-2 text-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  value={form.portal_notes || ""}
                  onChange={e => set("portal_notes", e.target.value)}
                  placeholder="Login hints or upload steps..."
                />
                <p className="text-xs text-muted-foreground mt-0.5">Login hints or upload steps. Never enter passwords here — reference the vault item label only.</p>
              </div>
            </div>
          </section>

          {/* Hold Notification Reasons */}
          <section>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Hold Notification Reasons</p>
            <p className="text-xs text-muted-foreground mb-3">
              Select which hold reasons trigger an email notification to the payer. Leave all unchecked to use defaults (ER, Admitted, SNF).
              <strong className="text-red-600"> AWOL, Signed Out, and Other will NEVER trigger notifications.</strong>
            </p>
            <div className="space-y-2">
              {[
                { value: "emergency_room",    label: "Sent To Emergency Room" },
                { value: "admitted_hospital", label: "Admitted to Hospital" },
                { value: "discharged_snf",    label: "Discharged to SNF" },
                { value: "returned",          label: "Returned to the Facility" },
              ].map(r => {
                const checked = (form.notify_for_hold_reasons || []).includes(r.value);
                return (
                  <div key={r.value} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id={`notify_${r.value}`}
                      checked={checked}
                      onChange={e => {
                        const current = form.notify_for_hold_reasons || [];
                        set("notify_for_hold_reasons", e.target.checked
                          ? [...current, r.value]
                          : current.filter(v => v !== r.value)
                        );
                      }}
                      className="w-4 h-4"
                    />
                    <label htmlFor={`notify_${r.value}`} className="text-sm cursor-pointer">{r.label}</label>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Late Fee Defaults */}
          <section>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Late Fee Defaults</p>
            <p className="text-xs text-muted-foreground mb-3">These defaults are inherited by new BillingProfiles created for this payer. Individual profiles can be overridden per resident.</p>
            <div className="space-y-3">
              <CheckField
                id="late_fee_enabled"
                label="Late Fees Enabled"
                checked={!!form.late_fee_enabled}
                onChange={v => set("late_fee_enabled", v)}
                description="Apply a late fee when invoices are past due"
              />
              {form.late_fee_enabled && (
                <div className="grid grid-cols-2 gap-3 ml-6">
                  <div>
                    <Label>Late Fee Amount ($)</Label>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      className="mt-1"
                      value={form.late_fee_amount || ""}
                      onChange={e => set("late_fee_amount", parseFloat(e.target.value) || null)}
                      placeholder="100"
                    />
                  </div>
                  <div>
                    <Label>Days After Due Date</Label>
                    <Input
                      type="number"
                      min="0"
                      className="mt-1"
                      value={form.late_fee_days || ""}
                      onChange={e => set("late_fee_days", parseInt(e.target.value) || null)}
                      placeholder="5"
                    />
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Notes */}
          <section>
            <Label>Internal Notes</Label>
            <textarea
              className="w-full mt-1 min-h-[60px] rounded-md border border-input bg-transparent px-3 py-2 text-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              value={form.notes || ""}
              onChange={e => set("notes", e.target.value)}
              placeholder="Billing instructions, edge cases, special rules..."
            />
          </section>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave} disabled={!form.alias || !form.canonical || mutation.isPending}>
            {mutation.isPending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}