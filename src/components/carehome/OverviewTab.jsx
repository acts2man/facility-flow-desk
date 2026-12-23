import React, { useState, useCallback, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Users, ShieldCheck, TrendingUp } from "lucide-react";
import { base44 } from "@/api/base44Client";

function Field({ label, name, type = "text", placeholder, value, onChangeLocal, onBlurLocal, readOnly }) {
  return (
    <div>
      <Label className="text-xs mb-1 block">{label}</Label>
      {type === "textarea" ? (
        <textarea
          rows={4}
          disabled={readOnly}
          value={value}
          onChange={(e) => onChangeLocal(e.target.value)}
          onBlur={(e) => onBlurLocal(e.target.value)}
          className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 resize-none"
          placeholder={placeholder}
        />
      ) : (
        <Input
          type={type}
          disabled={readOnly}
          value={value}
          onChange={(e) => onChangeLocal(e.target.value)}
          onBlur={(e) => onBlurLocal(e.target.value)}
          placeholder={placeholder}
          className="h-8 text-sm"
        />
      )}
    </div>
  );
}

// lockedFields: field names shown read only even though the rest of the tab saves (the Administrator Overseer edits her home's
// contact facts but not its name or licence number; the database enforces the same short list).
export default function OverviewTab({ careHome, facility, onUpdate, occupancyStats = {}, staffCount = 0, lockedFields = [] }) {
  const { occupied = 0, total = 0, pct: occupancyPct = 0 } = occupancyStats;

  const [form, setForm] = useState({
    name: careHome?.name || "",
    admin_staff: careHome?.admin_staff || "",
    address: careHome?.address || "",
    region: careHome?.region || "",
    notes: careHome?.notes || "",
  });
  const [localName, setLocalName] = useState(careHome?.name || "");
  const [localAdminStaff, setLocalAdminStaff] = useState(careHome?.admin_staff || "");
  const [localAddress, setLocalAddress] = useState(careHome?.address || "");
  const [localPhone, setLocalPhone] = useState(facility?.phone || "");
  const [localEmail, setLocalEmail] = useState(facility?.facility_email || "");
  const [localLicense, setLocalLicense] = useState(facility?.care_home_license_number || "");
  const [localNotes, setLocalNotes] = useState(careHome?.notes || "");
  const [saving, setSaving] = useState(false);
  const readOnly = !onUpdate;
  const locked = (f) => readOnly || lockedFields.includes(f);

  const handleFieldUpdate = useCallback(async (fieldName, value) => {
    if (!onUpdate) return;
    await onUpdate(fieldName, value);
    setForm(p => ({ ...p, [fieldName]: value }));
  }, [onUpdate]);

  async function handleSave() {
    if (!onUpdate) return;
    setSaving(true);
    // Save CareHome fields
    if (!locked("name")) await handleFieldUpdate("name", localName);
    await handleFieldUpdate("admin_staff", localAdminStaff);
    await handleFieldUpdate("address", localAddress);
    await handleFieldUpdate("notes", localNotes);
    // Save Facility fields (phone, facility_email + license). Locked fields are left out of the update.
    if (facility?.id) {
      const patch = { phone: localPhone, facility_email: localEmail };
      if (!locked("care_home_license_number")) patch.care_home_license_number = localLicense;
      await base44.entities.Facility.update(facility.id, patch);
    }
    setSaving(false);
  }

  const handlePhoneBlur = useCallback((v) => {
    if (!facility?.id) return;
    base44.entities.Facility.update(facility.id, { phone: v }).catch(err => console.error("Update failed:", err));
  }, [facility?.id]);
  const handleEmailBlur = useCallback((v) => {
    if (!facility?.id) return;
    base44.entities.Facility.update(facility.id, { facility_email: v }).catch(err => console.error("Update failed:", err));
  }, [facility?.id]);
  const handleLicenseBlur = useCallback((v) => {
    if (!facility?.id || lockedFields.includes("care_home_license_number")) return;
    base44.entities.Facility.update(facility.id, { care_home_license_number: v }).catch(err => console.error("Update failed:", err));
  }, [facility?.id, lockedFields]);
  const handleNameBlur = useCallback((v) => { if (!lockedFields.includes("name")) return handleFieldUpdate("name", v); }, [handleFieldUpdate, lockedFields]);
  const handleAdminStaffBlur = useCallback((v) => handleFieldUpdate("admin_staff", v), [handleFieldUpdate]);
  const handleAddressBlur = useCallback((v) => handleFieldUpdate("address", v), [handleFieldUpdate]);
  const handleNotesBlur = useCallback((v) => handleFieldUpdate("notes", v), [handleFieldUpdate]);

  return (
    <div className="space-y-6">
      {/* Stats — passed in from CareHomeDetail (single source of truth) */}
      <div className="grid grid-cols-3 gap-4 max-md:gap-2">
        <Card>
          <CardContent className="p-4 flex items-center gap-3 max-md:p-3 max-md:flex-col max-md:items-start max-md:gap-2">
            <div className="p-2 bg-blue-100 rounded-lg"><TrendingUp className="w-4 h-4 text-blue-600" /></div>
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground leading-tight">Occupancy Rate</p>
              <p className="text-xl font-bold text-blue-600">{occupancyPct}%</p>
              <p className="text-xs text-muted-foreground">{occupied}/{total} beds</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3 max-md:p-3 max-md:flex-col max-md:items-start max-md:gap-2">
            <div className="p-2 bg-green-100 rounded-lg"><ShieldCheck className="w-4 h-4 text-green-600" /></div>
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground leading-tight">Compliance Score</p>
              <p className="text-xl font-bold text-green-600">
                {careHome?.compliance_score != null ? `${careHome.compliance_score}%` : "—"}
              </p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3 max-md:p-3 max-md:flex-col max-md:items-start max-md:gap-2">
            <div className="p-2 bg-purple-100 rounded-lg"><Users className="w-4 h-4 text-purple-600" /></div>
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground leading-tight">Staff Members</p>
              <p className="text-xl font-bold text-purple-600">{staffCount}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Form */}
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-sm">Care Home Information</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Field label="Care Home Name" name="name" placeholder="Name..." value={localName} onChangeLocal={setLocalName} onBlurLocal={handleNameBlur} readOnly={locked("name")} />
          <Field label="Admin Staff (Email)" name="admin_staff" type="email" placeholder="admin@example.com" value={localAdminStaff} onChangeLocal={setLocalAdminStaff} onBlurLocal={handleAdminStaffBlur} readOnly={readOnly} />
          <div className="md:col-span-2"><Field label="Address" name="address" placeholder="Full address..." value={localAddress} onChangeLocal={setLocalAddress} onBlurLocal={handleAddressBlur} readOnly={readOnly} /></div>
          <Field label="Facility Phone (Operations)" name="facility_phone" type="text" placeholder="(916) 555-1234" value={localPhone} onChangeLocal={setLocalPhone} onBlurLocal={handlePhoneBlur} readOnly={readOnly} />
          <Field label="Facility Email (Operations)" name="facility_email" type="email" placeholder="operations@facility.com" value={localEmail} onChangeLocal={setLocalEmail} onBlurLocal={handleEmailBlur} readOnly={readOnly} />
          <div>
            <Label className="text-xs mb-1 block">Region</Label>
            <Select disabled={locked("region")} value={form.region} onValueChange={v => { setForm(p => ({ ...p, region: v })); handleFieldUpdate("region", v).catch(err => console.error("Update failed:", err)); }}>
              <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select region" /></SelectTrigger>
              <SelectContent>
                {["north","south","east","west","central"].map(r => (
                  <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">Total Beds</p>
              <p className="text-lg font-semibold text-foreground">{total}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">Occupied</p>
              <p className="text-lg font-semibold text-foreground">{occupied}</p>
            </div>
          </div>
          <div className="md:col-span-2"><Field label="RCFE License Number" name="care_home_license_number" placeholder="e.g. 123456" value={localLicense} onChangeLocal={setLocalLicense} onBlurLocal={handleLicenseBlur} readOnly={locked("care_home_license_number")} /></div>
          <div className="md:col-span-2"><Field label="Notes" name="notes" type="textarea" placeholder="General notes..." value={localNotes} onChangeLocal={setLocalNotes} onBlurLocal={handleNotesBlur} readOnly={readOnly} /></div>
        </CardContent>
      </Card>

      {!readOnly && (
        <div className="flex justify-end">
          <Button size="sm" onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : "Save Changes"}
          </Button>
        </div>
      )}
    </div>
  );
}