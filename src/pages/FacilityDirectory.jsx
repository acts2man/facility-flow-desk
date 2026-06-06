import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Building2, Search, Plus, Pencil, Trash2 } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";

const EMPTY_FORM = {
  name: "",
  address: "",
  capacity: "",
  llc_id: "",
  administrator_name: "",
  administrator_contact: "",
  phone: "",
  facility_phone: "",
  facility_email: "",
  care_home_license_number: "",
  status: "active",
};

export default function FacilityDirectory() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);

  const { data: facilities = [], isLoading } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list("-created_date", 500),
  });

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list(),
  });

  // Build a map of llc_id (string code) → LLC record for display
  const llcByCode = useMemo(() => {
    const map = {};
    llcs.forEach(l => { if (l.llc_id) map[l.llc_id] = l; });
    return map;
  }, [llcs]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return facilities
      .filter(f => !q ||
        f.name?.toLowerCase().includes(q) ||
        f.address?.toLowerCase().includes(q) ||
        f.llc_id?.toLowerCase().includes(q) ||
        llcByCode[f.llc_id]?.name?.toLowerCase().includes(q)
      )
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  }, [facilities, search, llcByCode]);

  const saveMutation = useMutation({
    mutationFn: async (data) => {
      if (editing) {
        return base44.entities.Facility.update(editing.id, data);
      } else {
        return base44.entities.Facility.create(data);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["facilities"] });
      toast({ title: editing ? "Facility updated" : "Facility created" });
      closeForm();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.Facility.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["facilities"] });
      toast({ title: "Facility deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
  };

  const openEdit = (facility) => {
    setEditing(facility);
    setForm({
      name: facility.name || "",
      address: facility.address || "",
      capacity: facility.capacity ?? "",
      llc_id: facility.llc_id || "",
      administrator_name: facility.administrator_name || "",
      administrator_contact: facility.administrator_contact || "",
      phone: facility.phone || "",
      facility_phone: facility.facility_phone || "",
      facility_email: facility.facility_email || "",
      care_home_license_number: facility.care_home_license_number || "",
      status: facility.status || "active",
    });
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditing(null);
    setForm(EMPTY_FORM);
  };

  const handleSave = () => {
    if (!form.name || !form.llc_id) {
      toast({ title: "Facility name and LLC are required", variant: "destructive" });
      return;
    }
    saveMutation.mutate({
      name: form.name,
      address: form.address,
      capacity: form.capacity !== "" ? Number(form.capacity) : undefined,
      llc_id: form.llc_id,
      administrator_name: form.administrator_name,
      administrator_contact: form.administrator_contact,
      phone: form.phone,
      facility_phone: form.facility_phone,
      facility_email: form.facility_email,
      care_home_license_number: form.care_home_license_number,
      status: form.status,
    });
  };

  const handleDelete = (facility) => {
    if (!confirm(`Delete "${facility.name}"? This cannot be undone.`)) return;
    deleteMutation.mutate(facility.id);
  };

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Facility Directory"
        description="Care homes and bed lease locations — single source of truth for all operations"
      >
        <Button onClick={openCreate} className="gap-2">
          <Plus className="w-4 h-4" />
          Add Facility
        </Button>
      </PageHeader>



      <Card className="mb-6">
        <CardContent className="pt-6 space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search by name, address, or LLC..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-10"
            />
          </div>
          <p className="text-sm text-muted-foreground">
            Showing {filtered.length} of {facilities.length} facility(ies)
          </p>
        </CardContent>
      </Card>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 gap-4">
          <Building2 className="w-12 h-12 text-muted-foreground/40" />
          <p className="text-lg font-semibold">No Facilities Found</p>
          <Button onClick={openCreate}>Add Your First Facility</Button>
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Facility Name</TableHead>
                <TableHead>Parent LLC</TableHead>
                <TableHead>LLC Code</TableHead>
                <TableHead>Address</TableHead>
                <TableHead>Facility Phone</TableHead>
                <TableHead>Facility Email</TableHead>
                <TableHead>Capacity</TableHead>
                <TableHead>License #</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(f => (
                <TableRow key={f.id}>
                  <TableCell className="font-medium">{f.name}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {llcByCode[f.llc_id]?.name || "—"}
                  </TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">{f.llc_id || "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground max-w-xs truncate">{f.address || "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{f.facility_phone || "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{f.facility_email || "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{f.capacity ?? "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{f.care_home_license_number || "—"}</TableCell>
                  <TableCell>
                    <Badge className={(f.status ?? "active") === "active" ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-800"}>
                      {(f.status ?? "active") === "active" ? "Active" : "Inactive"}
                    </Badge>
                  </TableCell>
                  <TableCell className="flex gap-1">
                    <Button variant="ghost" size="icon" onClick={() => openEdit(f)}>
                      <Pencil className="w-4 h-4" />
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => handleDelete(f)}>
                      <Trash2 className="w-4 h-4 text-red-600" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={showForm} onOpenChange={closeForm}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Facility" : "Add New Facility"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium">Parent LLC *</label>
              <select
                value={form.llc_id}
                onChange={e => setForm({ ...form, llc_id: e.target.value })}
                className="w-full border rounded-md p-2 text-sm mt-1"
              >
                <option value="">Select an LLC</option>
                {llcs.map(llc => (
                  <option key={llc.id} value={llc.llc_id}>
                    {llc.name} ({llc.llc_id})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-sm font-medium">Facility Name (DBA) *</label>
              <Input
                value={form.name}
                onChange={e => setForm({ ...form, name: e.target.value })}
                placeholder="e.g., Abounding Peace Elderly Care II"
                className="mt-1"
              />
            </div>
            <div>
               <label className="text-sm font-medium">Full Address</label>
               <textarea
                 value={form.address}
                 onChange={e => setForm({ ...form, address: e.target.value })}
                 placeholder="Street, City, State, ZIP"
                 className="w-full h-20 border rounded-md p-2 text-sm mt-1"
               />
             </div>
             <div>
               <label className="text-sm font-medium">Capacity (Beds)</label>
               <Input
                 type="number"
                 value={form.capacity}
                 onChange={e => setForm({ ...form, capacity: e.target.value })}
                 placeholder="e.g., 6"
                 className="mt-1"
               />
             </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">Administrator Name</label>
                <Input
                  value={form.administrator_name}
                  onChange={e => setForm({ ...form, administrator_name: e.target.value })}
                  placeholder="Optional"
                  className="mt-1"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Administrator Contact</label>
                <Input
                  value={form.administrator_contact}
                  onChange={e => setForm({ ...form, administrator_contact: e.target.value })}
                  placeholder="Phone or email"
                  className="mt-1"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">Facility Phone (Operations)</label>
                <Input
                  value={form.facility_phone}
                  onChange={e => setForm({ ...form, facility_phone: e.target.value })}
                  placeholder="(916) 555-1234"
                  className="mt-1"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Facility Email (Operations)</label>
                <Input
                  type="email"
                  value={form.facility_email}
                  onChange={e => setForm({ ...form, facility_email: e.target.value })}
                  placeholder="operations@facility.com"
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Care Home License Number</label>
              <Input
                value={form.care_home_license_number}
                onChange={e => setForm({ ...form, care_home_license_number: e.target.value })}
                placeholder="e.g. 123456"
                className="mt-1"
              />
            </div>
            <div>
              <label className="text-sm font-medium">Status</label>
              <select
                value={form.status}
                onChange={e => setForm({ ...form, status: e.target.value })}
                className="w-full border rounded-md p-2 text-sm mt-1"
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
            <div className="flex gap-3 justify-end pt-2">
              <Button variant="outline" onClick={closeForm}>Cancel</Button>
              <Button onClick={handleSave} disabled={saveMutation.isPending}>
                {saveMutation.isPending ? "Saving..." : editing ? "Save Changes" : "Add Facility"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}