import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Search, Plus, Pencil, Archive, ArchiveRestore, MapPin, Phone, Mail } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { useToast } from "@/components/ui/use-toast";

const EMPTY_FORM = { partner_facility_name:"", address:"", license_number:"", contact_name:"", contact_phone:"", contact_email:"", monthly_lease_rate:"", notes:"", active:true };

function validate(form) {
  const e = {};
  if (!form.partner_facility_name) e.partner_facility_name = "Required";
  if (!form.address) e.address = "Required";
  if (!form.license_number) e.license_number = "Required";
  if (form.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contact_email)) e.contact_email = "Invalid email";
  return e;
}

// Hoisted to MODULE SCOPE so its component identity is stable across
// PartnerDialog re-renders. Previously this lived inside PartnerDialog, so every
// keystroke (which calls setForm) redefined it with a fresh identity, remounting
// the input and dropping focus after a single character. State/handlers are
// passed in as props.
function PartnerField({ name, label, type = "text", rows, form, setForm, errors, setErrors }) {
  const err = errors[name];
  const onChange = (e) => {
    const { value } = e.target;
    setForm(p => ({ ...p, [name]: value }));
    setErrors(p => ({ ...p, [name]: "" }));
  };
  return (
    <div>
      <Label className="text-xs mb-1 block">{label}{err && <span className="text-red-500 ml-1">*</span>}</Label>
      {rows ? (
        <textarea rows={rows} value={form[name] || ""} onChange={onChange} className={`w-full rounded-md border px-3 py-2 text-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${err ? "border-red-400" : "border-input"}`} />
      ) : (
        <Input type={type} value={form[name] || ""} onChange={onChange} className={`h-8 text-sm ${err ? "border-red-400" : ""}`} />
      )}
      {err && <p className="text-xs text-red-500 mt-0.5">{err}</p>}
    </div>
  );
}

function PartnerDialog({ partner, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState(partner ? { ...EMPTY_FORM, ...partner } : EMPTY_FORM);
  const [errors, setErrors] = useState({});

  const saveMutation = useMutation({
    mutationFn: () => {
      const data = { ...form, monthly_lease_rate: parseFloat(form.monthly_lease_rate) || 0 };
      return partner?.id ? base44.entities.PartnerFacility.update(partner.id, data) : base44.entities.PartnerFacility.create(data);
    },
    onSuccess: () => { qc.invalidateQueries(["partner-facilities"]); toast({ title: partner?.id ? "Facility updated" : "Facility added" }); onClose(); },
  });

  function handleSave() {
    const e = validate(form);
    if (Object.keys(e).length) { setErrors(e); return; }
    saveMutation.mutate();
  }

  const fieldProps = { form, setForm, errors, setErrors };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl">
        <DialogHeader><DialogTitle>{partner?.id ? "Edit Partner Facility" : "Add Partner Facility"}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-4 py-2 max-h-[70vh] overflow-y-auto">
          <div className="col-span-2"><PartnerField name="partner_facility_name" label="Facility Name *" {...fieldProps} /></div>
          <div className="col-span-2"><PartnerField name="address" label="Address *" rows={2} {...fieldProps} /></div>
          <PartnerField name="license_number" label="License Number *" {...fieldProps} />
          <PartnerField name="monthly_lease_rate" label="Monthly Lease Rate ($/bed/month)" type="number" {...fieldProps} />
          <PartnerField name="contact_name" label="Contact Person" {...fieldProps} />
          <PartnerField name="contact_phone" label="Contact Phone" {...fieldProps} />
          <div className="col-span-2"><PartnerField name="contact_email" label="Contact Email" type="email" {...fieldProps} /></div>
          <div className="col-span-2"><PartnerField name="notes" label="Notes" rows={3} {...fieldProps} /></div>
          <div className="col-span-2 flex items-center gap-3">
            <Switch checked={!!form.active} onCheckedChange={v => setForm(p => ({ ...p, active: v }))} id="active-sw" />
            <label htmlFor="active-sw" className="text-sm">{form.active ? "Active" : "Inactive"} — inactive facilities won't appear in dropdowns</label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={saveMutation.isPending} onClick={handleSave}>
            {saveMutation.isPending ? "Saving..." : partner?.id ? "Save Changes" : "Add Facility"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ArchiveDialog({ partner, onClose }) {
  const qc = useQueryClient();
  const archiveMutation = useMutation({
    mutationFn: () => base44.entities.PartnerFacility.update(partner.id, { active: false }),
    onSuccess: () => { qc.invalidateQueries(["partner-facilities"]); onClose(); },
  });
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Archive Facility</DialogTitle></DialogHeader>
        <p className="text-sm">Archive <strong>{partner.partner_facility_name}</strong>? This will mark it as inactive and hide it from dropdowns.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={archiveMutation.isPending} onClick={() => archiveMutation.mutate()}>
            {archiveMutation.isPending ? "Archiving..." : "Archive"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function PartnerFacilities() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [editPartner, setEditPartner] = useState(null);
  const [archivePartner, setArchivePartner] = useState(null);
  const [addOpen, setAddOpen] = useState(false);

  const { data: partners = [], isLoading } = useQuery({
    queryKey: ["partner-facilities"],
    queryFn: () => base44.entities.PartnerFacility.list("-created_date"),
  });

  const restoreMutation = useMutation({
    mutationFn: (id) => base44.entities.PartnerFacility.update(id, { active: true }),
    onSuccess: () => { qc.invalidateQueries(["partner-facilities"]); toast({ title: "Facility restored" }); },
  });

  const filtered = useMemo(() => {
    return partners
      .filter(p => showInactive || p.active !== false)
      .filter(p => {
        if (!search) return true;
        const q = search.toLowerCase();
        return [p.partner_facility_name, p.address, p.license_number, p.contact_name].join(" ").toLowerCase().includes(q);
      });
  }, [partners, showInactive, search]);

  const active = partners.filter(p => p.active !== false);
  const archived = partners.filter(p => p.active === false);
  const avgRate = active.filter(p => p.monthly_lease_rate > 0).reduce((s, p, _, a) => s + p.monthly_lease_rate / a.length, 0);

  return (
    <div>
      <PageHeader title="Partner Facilities" description="External RCFE facilities where we lease beds for resident placement">
        <Button size="sm" onClick={() => setAddOpen(true)}><Plus className="w-3.5 h-3.5 mr-1.5" />Add Partner</Button>
      </PageHeader>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 mb-4">
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input placeholder="Search partners..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8 h-8 text-xs" />
        </div>
        <div className="flex items-center gap-2">
          <Switch checked={showInactive} onCheckedChange={setShowInactive} id="inactive" />
          <label htmlFor="inactive" className="text-xs text-muted-foreground">Show Inactive</label>
        </div>
      </div>

      {/* Table */}
      {isLoading ? (
        <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState icon={Search} title="No partner facilities" description="Add your first partner facility to get started." />
      ) : (
        <div className="rounded-lg border border-border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Facility Name</TableHead>
                <TableHead>Address</TableHead>
                <TableHead>License #</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Monthly Rate</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-20">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(p => (
                <TableRow key={p.id}>
                  <TableCell className="font-medium text-sm">{p.partner_facility_name}</TableCell>
                  <TableCell className="text-xs">
                    <span className="flex items-center gap-1 text-muted-foreground"><MapPin className="w-3 h-3 shrink-0" />{p.address}</span>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{p.license_number}</TableCell>
                  <TableCell className="text-xs">
                    {p.contact_name && <p className="font-medium">{p.contact_name}</p>}
                    {p.contact_phone && <span className="flex items-center gap-1 text-muted-foreground"><Phone className="w-3 h-3" />{p.contact_phone}</span>}
                    {p.contact_email && <span className="flex items-center gap-1 text-muted-foreground"><Mail className="w-3 h-3" />{p.contact_email}</span>}
                  </TableCell>
                  <TableCell>
                    {p.monthly_lease_rate > 0 ? (
                      <div>
                        <p className="text-sm font-semibold text-green-600">${p.monthly_lease_rate.toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>
                        <p className="text-xs text-muted-foreground">per bed/month</p>
                      </div>
                    ) : <span className="text-muted-foreground text-xs">—</span>}
                  </TableCell>
                  <TableCell>
                    {p.active !== false
                      ? <Badge variant="default" className="text-xs">Active</Badge>
                      : <Badge variant="secondary" className="text-xs">Inactive</Badge>
                    }
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setEditPartner(p)}>
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                      {p.active !== false ? (
                        <Button size="icon" variant="ghost" className="h-7 w-7 text-amber-600" onClick={() => setArchivePartner(p)}>
                          <Archive className="w-3.5 h-3.5" />
                        </Button>
                      ) : (
                        <Button size="icon" variant="ghost" className="h-7 w-7 text-emerald-600" onClick={() => restoreMutation.mutate(p.id)}>
                          <ArchiveRestore className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Summary stats */}
      <div className="grid grid-cols-3 gap-4 mt-6">
        {[
          { label: "Total Partners", value: active.length, color: "text-primary" },
          { label: "Average Lease Rate", value: avgRate > 0 ? `$${avgRate.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—", color: "text-green-600" },
          { label: "Archived", value: archived.length, color: "text-muted-foreground" },
        ].map(s => (
          <Card key={s.label}><CardContent className="p-4">
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
          </CardContent></Card>
        ))}
      </div>

      {addOpen && <PartnerDialog onClose={() => setAddOpen(false)} />}
      {editPartner && <PartnerDialog partner={editPartner} onClose={() => setEditPartner(null)} />}
      {archivePartner && <ArchiveDialog partner={archivePartner} onClose={() => setArchivePartner(null)} />}
    </div>
  );
}