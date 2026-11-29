import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { AlertCircle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

/**
 * BillingContactSelector
 * Allows selection of an existing BillingContact or manual entry with deduplication.
 * 
 * Props:
 * - value: { id, name, email, phone, type } OR { billing_contact_id, billing_contact_name, billing_contact_email, billing_contact_phone, billing_contact_type }
 * - onChange: callback with updated contact info
 * - required: boolean
 */
// canSaveToDirectory: whether this login may add a contact to the Billing Contact Directory (billing_contact is writable only by
// finance seats). When false the "Save to Billing Contact Directory" checkbox is not rendered and saveToDirectory can never be
// set. Defaults to false so a caller that forgets the prop fails closed; see src/lib/billingContactWriteAccess.js.
export default function BillingContactSelector({ value = {}, onChange, required = false, canSaveToDirectory = false }) {
  const { toast } = useToast();
  
  // Normalize incoming value to use either 'id' or 'billing_contact_id' format
  const contactId = value.id || value.billing_contact_id || "";
  const contactName = value.name || value.billing_contact_name || "";
  const contactEmail = value.email || value.billing_contact_email || "";
  const contactPhone = value.phone || value.billing_contact_phone || "";
  const contactType = value.type || value.billing_contact_type || "";
  
  const [manualEntry, setManualEntry] = useState(!contactId);
  const [manualType, setManualType] = useState(contactType || "");
  const [manualName, setManualName] = useState(contactName || "");
  const [manualEmail, setManualEmail] = useState(contactEmail || "");
  const [manualPhone, setManualPhone] = useState(contactPhone || "");
  const [saveToDirectory, setSaveToDirectory] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [duplicateModal, setDuplicateModal] = useState(null); // { type: "soft" | "hard", existing: contact }

  const { data: contacts = [] } = useQuery({
    queryKey: ["billing-contacts"],
    queryFn: () => base44.entities.BillingContact.filter({ status: "active" }),
  });

  // Filter contacts by type + search
  const filtered = useMemo(() => {
    let result = contacts;
    
    // Filter by selected contact type if set
    if (manualType) {
      result = result.filter(c => c.type === manualType);
    }
    
    // Filter by search text
    if (searchText) {
      const q = searchText.toLowerCase();
      result = result.filter(c => c.name.toLowerCase().includes(q));
    }
    
    return result;
  }, [contacts, manualType, searchText]);

  const normalizeMutation = useMutation({
    mutationFn: async () => {
      if (!contactName || !contactType) {
        throw new Error("Contact name and type required");
      }
      const res = await base44.functions.invoke("normalizeBillingContactName", {
        name: contactName,
        type: contactType,
      });
      return res.data;
    },
    onSuccess: (result) => {
      if (result.existing_contact_id) {
        // Use existing contact
        const contact = contacts.find(c => c.id === result.existing_contact_id);
        if (contact) {
          onChange({
            id: contact.id,
            name: contact.name,
            email: contact.email,
            phone: contact.phone,
            type: contact.type,
          });
          setManualEntry(false);
          toast({
            title: result.fuzzy_matched 
              ? `Matched to existing contact: ${contact.name}` 
              : `Using existing contact: ${contact.name}`,
          });
        }
      } else {
        // New contact — keep manual entry
        onChange({
          ...value,
          name: result.normalized_name,
          id: contactId,
        });
        toast({ title: "New contact (will be created on save)" });
      }
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Duplicate detection (enforced at UI level before save)
  const checkForDuplicates = () => {
    if (!manualName) return null;

    const normalizedEmail = (manualEmail || "").toLowerCase().trim();
    const normalizedName = manualName.toLowerCase().trim();

    // Hard duplicate: exact email match (CRITICAL — blocks creation)
    if (normalizedEmail) {
      const hardDuplicate = contacts.find(c => 
        c.email && c.email.toLowerCase().trim() === normalizedEmail
      );
      if (hardDuplicate) {
        console.log("[BillingContactSelector] [Hard Duplicate] Email match found:", hardDuplicate.id, hardDuplicate.name);
        return { type: "hard", existing: hardDuplicate };
      }
    }

    // Soft duplicate: same type + similar name (warning only)
    if (manualType && normalizedName) {
      const softDuplicate = contacts.find(c => 
        c.type === manualType && 
        c.name && 
        (c.name.toLowerCase().includes(normalizedName) || normalizedName.includes(c.name.toLowerCase()))
      );
      if (softDuplicate) {
        console.log("[BillingContactSelector] [Soft Duplicate] Name match found:", softDuplicate.id, softDuplicate.name);
        return { type: "soft", existing: softDuplicate };
      }
    }

    return null;
  };

  return (
    <div className="space-y-3 border rounded-lg p-3 bg-blue-50/50">
      <Label className="text-sm font-semibold">Billing Contact</Label>

      {!manualEntry ? (
      // SELECT MODE
      <div className="space-y-2">
      <div>
        <Label className="text-xs">Filter by Type (optional)</Label>
        <Select
          value={manualType}
          onValueChange={v => setManualType(v)}
        >
          <SelectTrigger className="mt-1 h-8 text-xs">
            <SelectValue placeholder="All types" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={null}>All types</SelectItem>
            <SelectItem value="payee_service">Payee Service</SelectItem>
            <SelectItem value="fiduciary">Fiduciary</SelectItem>
            <SelectItem value="family">Family</SelectItem>
            <SelectItem value="resident">Resident</SelectItem>
            <SelectItem value="other">Other</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Select value={contactId} onValueChange={v => {
        const contact = contacts.find(c => c.id === v);
        if (!contact) return;
        console.log("[BillingContactSelector] Selected contact:", contact.name, "type:", contact.type, "from filtered:", filtered.map(c => `${c.name}(${c.type})`));
        onChange({
          id: contact.id,
          name: contact.name,
          email: contact.email,
          phone: contact.phone,
          type: contact.type,
          saveToDirectory: true,
        });
        setManualType("");
      }}>
        <SelectTrigger>
          <SelectValue placeholder="Select from directory or enter manually" />
        </SelectTrigger>
        <SelectContent>
          {filtered.length === 0 ? (
            <div className="p-2 text-xs text-muted-foreground">
              {manualType ? "No contacts found for this type" : "No contacts found"}
            </div>
          ) : (
            filtered.map(c => (
              <SelectItem key={c.id} value={c.id}>
                {c.name} ({c.type})
              </SelectItem>
            ))
          )}
        </SelectContent>
      </Select>
          <button
            type="button"
            onClick={() => setManualEntry(true)}
            className="text-xs text-primary underline"
          >
            or enter manually
          </button>
        </div>
      ) : (
        // MANUAL ENTRY MODE
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Contact Type *</Label>
              <Select
                value={manualType}
                onValueChange={v => {
                  setManualType(v);
                  console.log("[BillingContactSelector] Manual type selected:", v, "saveToDirectory:", saveToDirectory);
                  onChange({ ...value, type: v, saveToDirectory });
                }}
              >
                <SelectTrigger className="mt-1 h-8 text-xs">
                  <SelectValue placeholder="Select type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="payee_service">Payee Service</SelectItem>
                  <SelectItem value="fiduciary">Fiduciary</SelectItem>
                  <SelectItem value="family">Family</SelectItem>
                  <SelectItem value="resident">Resident</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Contact Name *</Label>
              <Input
                type="text"
                className="mt-1 h-8 text-xs"
                placeholder="CEPS, John Smith, etc."
                value={manualName}
                onChange={e => {
                  setManualName(e.target.value);
                  onChange({ ...value, name: e.target.value, saveToDirectory });
                }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Email</Label>
              <Input
                type="email"
                className="mt-1 h-8 text-xs"
                placeholder="billing@contact.com"
                value={manualEmail}
                onChange={e => {
                  setManualEmail(e.target.value);
                  onChange({ ...value, email: e.target.value, saveToDirectory });
                }}
              />
            </div>
            <div>
              <Label className="text-xs">Phone</Label>
              <Input
                type="tel"
                className="mt-1 h-8 text-xs"
                placeholder="+1-555-0000"
                value={manualPhone}
                onChange={e => {
                  setManualPhone(e.target.value);
                  onChange({ ...value, phone: e.target.value, saveToDirectory });
                }}
              />
            </div>
          </div>

          {canSaveToDirectory && (
            <>
          <div className="flex items-center gap-2 border-t border-border/50 pt-2 mt-2">
            <input
              type="checkbox"
              id="save_to_dir"
              checked={saveToDirectory}
              onChange={e => {
                const checked = e.target.checked;
                setSaveToDirectory(checked);
                console.log("[BillingContactSelector] Save to Directory toggled:", checked);
                onChange({ ...value, saveToDirectory: checked });
              }}
              className="w-4 h-4 rounded"
            />
            <Label htmlFor="save_to_dir" className="text-xs cursor-pointer">
              Save to Billing Contact Directory
            </Label>
          </div>
          {saveToDirectory && (
            <p className="text-xs text-muted-foreground italic">
              This contact will be reusable across all residents
            </p>
          )}
            </>
          )}
          {!saveToDirectory && (
            <p className="text-xs text-muted-foreground italic">
              This contact will only be linked to this billing profile
            </p>
          )}

          {contactName && contactType && saveToDirectory && (
            <button
              type="button"
              onClick={() => {
                const dup = checkForDuplicates();
                if (dup) {
                  setDuplicateModal(dup);
                } else {
                  toast({ title: "No duplicates found — ready to save" });
                }
              }}
              disabled={normalizeMutation.isPending}
              className="text-xs text-blue-600 underline hover:text-blue-700"
            >
              Check for duplicates
            </button>
          )}

          <button
            type="button"
            onClick={() => setManualEntry(false)}
            className="text-xs text-muted-foreground underline"
          >
            or select from directory
          </button>
        </div>
      )}

      {contactName && (
        <div className="text-xs bg-white rounded p-2 border border-blue-200">
          <p className="font-medium">{contactName}</p>
          {contactEmail && <p className="text-muted-foreground">{contactEmail}</p>}
          {contactPhone && <p className="text-muted-foreground">{contactPhone}</p>}
        </div>
      )}

      {required && !contactName && (
        <div className="flex items-start gap-2 text-xs bg-red-50 border border-red-200 rounded p-2 text-red-700">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>Billing contact is required</span>
        </div>
      )}

      {/* Duplicate Confirmation Modal */}
      <Dialog open={!!duplicateModal} onOpenChange={(open) => { if (!open) setDuplicateModal(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {duplicateModal?.type === "hard" ? "Contact Already Exists" : "Similar Contact Found"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {duplicateModal?.type === "hard" ? (
              <>
                <p className="text-sm">
                  A contact with email <strong>{manualEmail}</strong> already exists:
                </p>
                <div className="bg-blue-50 border border-blue-200 rounded p-3 text-sm">
                  <p className="font-semibold text-blue-900">{duplicateModal.existing.name}</p>
                  {duplicateModal.existing.email && <p className="text-xs text-blue-700">{duplicateModal.existing.email}</p>}
                </div>
                <p className="text-xs text-muted-foreground">
                  This contact cannot be recreated. Using the existing contact.
                </p>
              </>
            ) : (
              <>
                <p className="text-sm">
                  A similar contact already exists: <strong>{duplicateModal?.existing.name}</strong> ({duplicateModal?.existing.type})
                </p>
                <p className="text-xs text-muted-foreground">
                  Would you like to use this contact or create a new one?
                </p>
              </>
            )}
          </div>
          <DialogFooter>
            {duplicateModal?.type === "soft" && (
              <Button
                variant="outline"
                onClick={() => setDuplicateModal(null)}
              >
                Create New
              </Button>
            )}
            <Button
              onClick={() => {
                const existing = duplicateModal?.existing;
                if (existing) {
                  onChange({
                    id: existing.id,
                    name: existing.name,
                    email: existing.email,
                    phone: existing.phone,
                    type: existing.type,
                  });
                  setManualEntry(false);
                  setDuplicateModal(null);
                  toast({ 
                    title: "Using existing contact",
                  });
                }
              }}
            >
              {duplicateModal?.type === "hard" ? "OK" : "Use Existing"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}