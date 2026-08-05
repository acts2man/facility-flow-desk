import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import AdminSecretField from "@/components/adminPersonnel/AdminSecretField";
import { relationshipLabel, updateAdminPerson } from "@/lib/adminPersonnelData";
import { AlertTriangle, Pencil } from "lucide-react";

function Row({ label, value }) {
  return (
    <div className="grid grid-cols-3 gap-2 py-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="col-span-2 break-words">{value || <span className="text-muted-foreground">—</span>}</span>
    </div>
  );
}

function Section({ title, children }) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </div>
  );
}

function formatMoney(amount) {
  if (amount === null || amount === undefined || amount === "") return null;
  const n = Number(amount);
  if (!Number.isFinite(n)) return null;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/**
 * Detail panel for one Administrative Personnel record.
 *
 * Sections: Identity · Contact & address · Compensation · Banking · Links · Notes.
 *
 * The three secret values are rendered by AdminSecretField, which is the only
 * path to them: this component receives has_ssn / has_bank_account /
 * has_bank_routing and the *_last4 columns from get_admin_personnel and never
 * sees an encrypted column or a plaintext value.
 */
export default function AdminPersonnelDetail({ open, onOpenChange, person, onEdit, onRefresh }) {
  const { toast } = useToast();
  const [linkOpen, setLinkOpen] = useState(false);
  const [vendorId, setVendorId] = useState("");
  const [linking, setLinking] = useState(false);

  // Needed both to name an already-linked vendor and to populate the picker,
  // so it loads with the panel rather than with the dialog.
  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors", "admin-personnel-link"],
    queryFn: () => base44.entities.Vendor.list(),
    enabled: open,
  });

  const sortedVendors = useMemo(
    () => [...vendors].sort((a, b) => (a.display_name || "").localeCompare(b.display_name || "")),
    [vendors],
  );

  const linkedVendor = useMemo(
    () => vendors.find(v => v.id === person?.vendor_id) || null,
    [vendors, person?.vendor_id],
  );

  if (!person) return null;

  const cityStateZip = [person.city, person.state].filter(Boolean).join(", ");
  const addressLine2 = [cityStateZip, person.zip].filter(Boolean).join(" ");

  const handleLinkVendor = async () => {
    if (!vendorId) return;
    setLinking(true);
    try {
      await updateAdminPerson(person.id, { vendor_id: vendorId });
      toast({ title: "Vendor linked" });
      setLinkOpen(false);
      setVendorId("");
      await onRefresh?.();
    } catch (err) {
      toast({ title: "Could not link vendor", description: err?.message, variant: "destructive" });
    } finally {
      setLinking(false);
    }
  };

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2 flex-wrap pr-8">
              {person.full_legal_name}
              <Badge variant={person.is_active ? "default" : "outline"} className="text-xs">
                {person.is_active ? "Active" : "Inactive"}
              </Badge>
            </SheetTitle>
            <SheetDescription>
              {[person.title, relationshipLabel(person.relationship_type)].filter(Boolean).join(" · ")}
            </SheetDescription>
          </SheetHeader>

          <div className="mt-4">
            <Button variant="outline" size="sm" onClick={() => onEdit?.(person)}>
              <Pencil className="w-3.5 h-3.5 mr-1.5" />
              Edit details
            </Button>
          </div>

          <div className="mt-5 space-y-5">
            <Section title="Identity">
              <Row label="Full legal name" value={person.full_legal_name} />
              <Row label="Preferred name" value={person.preferred_name} />
              <Row label="Title" value={person.title} />
              <Row label="Relationship" value={relationshipLabel(person.relationship_type)} />
              <Row label="Start date" value={person.start_date} />
              <Row label="End date" value={person.end_date} />
              <div className="pt-2">
                <AdminSecretField
                  personId={person.id}
                  field="ssn"
                  label="SSN"
                  last4={person.ssn_last4}
                  hasValue={!!person.has_ssn}
                  onSaved={onRefresh}
                />
              </div>
            </Section>

            <Separator />

            <Section title="Contact & address">
              <Row label="Email" value={person.contact_email} />
              <Row label="Phone" value={person.contact_phone} />
              <Row label="Address" value={person.address} />
              <Row label="City / State / ZIP" value={addressLine2} />
            </Section>

            <Separator />

            <Section title="Compensation">
              <Row label="Pay basis" value={person.pay_basis} />
              <Row label="Pay amount" value={formatMoney(person.pay_amount)} />
              <Row label="Pay frequency" value={person.pay_frequency} />
              <Row label="Notes" value={person.comp_notes} />
            </Section>

            <Separator />

            <Section title="Banking">
              <Row label="Bank" value={person.bank_name} />
              <div className="space-y-2 pt-1">
                <AdminSecretField
                  personId={person.id}
                  field="bank_account"
                  label="Account number"
                  last4={person.bank_account_last4}
                  hasValue={!!person.has_bank_account}
                  onSaved={onRefresh}
                />
                <AdminSecretField
                  personId={person.id}
                  field="bank_routing"
                  label="Routing number"
                  last4={person.bank_routing_last4}
                  hasValue={!!person.has_bank_routing}
                  onSaved={onRefresh}
                />
              </div>
            </Section>

            <Separator />

            <Section title="Links">
              {person.vendor_id ? (
                <Row label="Vendor" value={linkedVendor?.display_name || "Linked"} />
              ) : (
                <div className="rounded-md border border-amber-300 bg-amber-50 p-3 space-y-2">
                  <p className="text-sm text-amber-900 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    No vendor record — this person&apos;s payments cannot appear on a 1099.
                  </p>
                  <Button size="sm" variant="outline" onClick={() => setLinkOpen(true)}>
                    Link a vendor
                  </Button>
                </div>
              )}
              <Row label="Staff record" value={person.staff_id ? "Linked" : null} />
            </Section>

            <Separator />

            <Section title="Notes">
              <p className="text-sm whitespace-pre-wrap">
                {person.notes || <span className="text-muted-foreground">—</span>}
              </p>
            </Section>
          </div>
        </SheetContent>
      </Sheet>

      {/* Links an EXISTING vendor. Never creates one — a new vendor is a
          deliberate finance action that belongs on the Vendors screen. */}
      <Dialog open={linkOpen} onOpenChange={(v) => { setLinkOpen(v); if (!v) setVendorId(""); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Link a vendor</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Vendor</Label>
            <Select value={vendorId} onValueChange={setVendorId}>
              <SelectTrigger><SelectValue placeholder="Select a vendor" /></SelectTrigger>
              <SelectContent>
                {sortedVendors.map(v => (
                  <SelectItem key={v.id} value={v.id}>{v.display_name || v.legal_name || v.id}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLinkOpen(false)} disabled={linking}>Cancel</Button>
            <Button onClick={handleLinkVendor} disabled={!vendorId || linking}>
              {linking ? "Linking..." : "Link"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
