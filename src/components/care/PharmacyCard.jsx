import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Store } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { canManageSensitiveResidentData } from "@/lib/permissions";
import { overseerSetResidentPharmacy } from "@/lib/pharmacyApi";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  CONTACT_FIELDS, CONTACT_LABELS, OTHER_CHOICE, NO_CHOICE,
  choiceForResident, otherDraftFromResident, contactDraftFromPharmacy,
  validateChoice, residentPayloadForChoice, pharmacyContactPayload,
  contactDraftDiffers, otherDraftDiffers, pharmacyOptions, pharmacyCardAccess, isPlausibleEmail,
  OVERSEER_PHARMACY_PICK_ENABLED,
} from "@/lib/pharmacy";

// "Pharmacy" card at the top of a resident's MAR tab, desktop and phone (variant="mobile").
//
//  - Dropdown: the shared list + "Other" (a write-in).
//  - A listed pharmacy: its address / phone / fax / email show as editable boxes (empty ones included). Saving writes the
//    PHARMACY row, so the new value shows on every resident who uses it.
//  - "Other": a name line plus the same four boxes, saved on the resident.
//  - Read-only for anyone who may not edit. The Administrator Overseer may pick her residents' pharmacy (owner decision
//    2026-12-29; the rest of her MAR tab stays view-only) through overseer_set_resident_pharmacy(); she never edits the shared list.
//
// Gates use the REAL identity (actualUser / actualFunctionalRole), never the impersonated one, like the rest of the MAR tab.

const selectClass =
  "w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-70";

export default function PharmacyCard({ residentId, variant = "desktop" }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualUser, actualFunctionalRole } = useAuth();
  const mobile = variant === "mobile";

  const canManage = canManageSensitiveResidentData(actualFunctionalRole, actualUser?.role);
  const isOverseerSeat = actualFunctionalRole === "home_overseer";
  const access = pharmacyCardAccess({
    canManage,
    isOverseer: isOverseerSeat,
    overseerEditEnabled: OVERSEER_PHARMACY_PICK_ENABLED,
  });

  const residentKey = ["resident-pharmacy", residentId];
  const { data: resident, isLoading: residentLoading } = useQuery({
    queryKey: residentKey,
    queryFn: () => base44.entities.Resident.get(residentId),
    enabled: !!residentId,
  });
  const { data: pharmacies = [], isLoading: listLoading } = useQuery({
    queryKey: ["pharmacies"],
    queryFn: () => base44.entities.Pharmacy.list(),
  });

  const [choice, setChoice] = useState(NO_CHOICE);
  const [other, setOther] = useState(otherDraftFromResident(null));
  const [contact, setContact] = useState(contactDraftFromPharmacy(null));
  const [error, setError] = useState(null);

  const savedChoice = choiceForResident(resident);
  const savedPharmacy = pharmacies.find((p) => p.id === choice) || null;

  // Load what is stored: on first load, after a save, and when someone else changed the pharmacy row.
  useEffect(() => {
    if (!resident) return;
    setChoice(choiceForResident(resident));
    setOther(otherDraftFromResident(resident));
  }, [resident]);

  useEffect(() => {
    setContact(contactDraftFromPharmacy(savedPharmacy));
  }, [choice, savedPharmacy?.id, savedPharmacy?.address, savedPharmacy?.phone, savedPharmacy?.fax, savedPharmacy?.email]);

  const options = useMemo(() => pharmacyOptions(pharmacies, savedChoice), [pharmacies, savedChoice]);

  const isListed = choice !== NO_CHOICE && choice !== OTHER_CHOICE;
  const isOther = choice === OTHER_CHOICE;
  const choiceChanged = choice !== savedChoice;
  const dirty =
    choiceChanged ||
    (isOther && otherDraftDiffers(other, resident)) ||
    (isListed && access.canEditContact && contactDraftDiffers(contact, savedPharmacy));

  const saveMutation = useMutation({
    mutationFn: async () => {
      // 1. The shared pharmacy row first, so a refusal stops before the resident is pointed at it.
      if (isListed && access.canEditContact && savedPharmacy && contactDraftDiffers(contact, savedPharmacy)) {
        await base44.entities.Pharmacy.update(savedPharmacy.id, pharmacyContactPayload(contact));
      }
      // 2. The resident's own choice (only if it, or the write-in values, changed).
      if (access.canPick && (choiceChanged || (isOther && otherDraftDiffers(other, resident)))) {
        if (!canManage && isOverseerSeat) {
          await overseerSetResidentPharmacy(residentId, choice, other);
        } else {
          await base44.entities.Resident.update(residentId, residentPayloadForChoice(choice, other));
        }
      }
    },
    onSuccess: () => {
      setError(null);
      qc.invalidateQueries({ queryKey: residentKey });
      qc.invalidateQueries({ queryKey: ["pharmacies"] });
      qc.invalidateQueries({ queryKey: ["resident", residentId] });
      toast({ title: "Pharmacy saved" });
    },
    onError: (err) => toast({ title: "Could not save the pharmacy", description: err?.message, variant: "destructive" }),
  });

  const onSave = () => {
    const problem = validateChoice(choice, other);
    if (problem) { setError(problem); return; }
    if (isListed && access.canEditContact && !isPlausibleEmail(contact.email)) {
      setError("That email address does not look right.");
      return;
    }
    setError(null);
    saveMutation.mutate();
  };

  const inputH = mobile ? "h-11" : "";
  const readOnly = access.readOnly;
  const contactReadOnly = isListed ? !access.canEditContact : readOnly;
  const loading = residentLoading || listLoading;

  const contactBoxes = (values, setValues, disabled) => (
    <div className={mobile ? "space-y-3" : "grid grid-cols-2 gap-3"}>
      {CONTACT_FIELDS.map((f) => (
        <div key={f}>
          <Label htmlFor={`pharmacy-${variant}-${f}`}>{CONTACT_LABELS[f]}</Label>
          <Input
            id={`pharmacy-${variant}-${f}`}
            className={inputH}
            value={values[f]}
            disabled={disabled}
            inputMode={f === "phone" || f === "fax" ? "tel" : f === "email" ? "email" : undefined}
            onChange={(e) => setValues({ ...values, [f]: e.target.value })}
          />
        </div>
      ))}
    </div>
  );

  return (
    <Card data-testid="pharmacy-card" className={mobile ? "rounded-xl" : ""}>
      <CardHeader className="pb-2 pt-4 px-4">
        <div className="flex items-center gap-2">
          <Store className="w-4 h-4 text-muted-foreground" />
          <span className="text-sm font-semibold">Pharmacy</span>
          {readOnly && <span className="text-xs text-muted-foreground">(view only)</span>}
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-4 space-y-3">
        {loading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : (
          <>
            <div>
              <Label htmlFor={`pharmacy-${variant}-choice`}>Pharmacy used</Label>
              <select
                id={`pharmacy-${variant}-choice`}
                className={`${selectClass} ${mobile ? "h-11" : "h-9"}`}
                value={choice}
                disabled={!access.canPick}
                onChange={(e) => { setChoice(e.target.value); setError(null); }}
              >
                <option value={NO_CHOICE}>Not recorded</option>
                {options.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}{p.is_active === false ? " (retired)" : ""}</option>
                ))}
                <option value={OTHER_CHOICE}>Other</option>
              </select>
            </div>

            {isOther && (
              <div>
                <Label htmlFor={`pharmacy-${variant}-other-name`}>Pharmacy name *</Label>
                <Input
                  id={`pharmacy-${variant}-other-name`}
                  className={inputH}
                  value={other.name}
                  disabled={readOnly}
                  placeholder="Write in the pharmacy's name"
                  onChange={(e) => setOther({ ...other, name: e.target.value })}
                />
              </div>
            )}

            {isListed && contactBoxes(contact, setContact, contactReadOnly)}
            {isOther && contactBoxes(other, setOther, readOnly)}

            {isListed && (
              <p className="text-xs text-muted-foreground">
                {access.canEditContact
                  ? "These details belong to the pharmacy. Saving them changes them for every resident who uses it."
                  : "These details are shared by every resident who uses this pharmacy."}
              </p>
            )}
            {isOther && (
              <p className="text-xs text-muted-foreground">Write-in pharmacy: saved for this resident only.</p>
            )}

            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

            {!readOnly && (
              <div className="flex justify-end">
                <Button
                  size="sm"
                  className={mobile ? "min-h-[44px] w-full" : ""}
                  onClick={onSave}
                  disabled={!dirty || saveMutation.isPending}
                >
                  {saveMutation.isPending ? "Saving..." : "Save pharmacy"}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
