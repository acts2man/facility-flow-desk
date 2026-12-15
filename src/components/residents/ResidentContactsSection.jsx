import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Pencil, Trash2, Phone, Mail, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { CONTACT_TYPE_OPTIONS, MASTERCARE_NAVIGATOR_TYPE, contactTypeLabel } from "@/lib/residentContactTypes";

const TYPE_COLORS = {
  family:     "bg-blue-50 text-blue-700",
  caseworker: "bg-purple-50 text-purple-700",
  attorney:   "bg-amber-50 text-amber-700",
  [MASTERCARE_NAVIGATOR_TYPE]: "bg-teal-50 text-teal-700",
  other:      "bg-gray-100 text-gray-600",
};

const empty = { name: "", relationship: "", phone: "", email: "", type: "family", notes: "" };

export default function ResidentContactsSection({ residentId, allowDelete = true }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(empty);

  const { data: contacts = [] } = useQuery({
    queryKey: ["resident-contacts", residentId],
    queryFn: () => base44.entities.ResidentContact.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  // resident_contact.notes arrives in its own migration; the Notes box stays
  // hidden (and the save leaves it out) until a probe select on it succeeds.
  const { data: hasNotesColumn = false } = useQuery({
    queryKey: ["resident-contact-has-notes"],
    queryFn: async () => {
      const { error } = await supabase.from("resident_contact").select("notes").limit(1);
      return !error;
    },
    staleTime: Infinity,
  });

  const saveMutation = useMutation({
    mutationFn: ({ notes, ...rest }) => {
      const data = hasNotesColumn ? { ...rest, notes: notes.trim() || null } : rest;
      return editing
        ? base44.entities.ResidentContact.update(editing.id, data)
        : base44.entities.ResidentContact.create({ ...data, resident_id: residentId });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-contacts", residentId] });
      setOpen(false); setEditing(null); setForm(empty);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.ResidentContact.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["resident-contacts", residentId] }),
  });

  const openNew = () => { setEditing(null); setForm(empty); setOpen(true); };
  const openEdit = (c) => { setEditing(c); setForm({ name: c.name, relationship: c.relationship || "", phone: c.phone || "", email: c.email || "", type: c.type || "family", notes: c.notes || "" }); setOpen(true); };
  const f = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  return (
    <>
      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <CardTitle className="text-sm font-medium text-muted-foreground">Additional Contacts</CardTitle>
          <Button size="sm" variant="outline" onClick={openNew}><Plus className="w-3.5 h-3.5 mr-1.5" />Add</Button>
        </CardHeader>
        <CardContent>
          {contacts.length === 0 ? (
            <p className="text-sm text-muted-foreground italic text-center py-2">No contacts added.</p>
          ) : (
            <div className="space-y-2">
              {contacts.map(c => (
                <div key={c.id} className="flex items-start justify-between gap-2 border border-border rounded-lg p-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium">{c.name}</p>
                      {c.relationship && <span className="text-xs text-muted-foreground">· {c.relationship}</span>}
                      <Badge variant="outline" className={`text-xs ${TYPE_COLORS[c.type] || ""}`}>{contactTypeLabel(c.type)}</Badge>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                      {c.phone && <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{c.phone}</span>}
                      {c.email && <span className="flex items-center gap-1"><Mail className="w-3 h-3" />{c.email}</span>}
                    </div>
                    {c.notes && (
                      <p className="flex items-start gap-1 text-xs text-muted-foreground whitespace-pre-wrap break-words">
                        <StickyNote className="w-3 h-3 mt-0.5 shrink-0" />{c.notes}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(c)}><Pencil className="w-3 h-3" /></Button>
                    {allowDelete && <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => deleteMutation.mutate(c.id)}><Trash2 className="w-3 h-3" /></Button>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{editing ? "Edit Contact" : "Add Contact"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Name *</Label><Input value={form.name} onChange={f("name")} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Relationship</Label><Input value={form.relationship} onChange={f("relationship")} placeholder="e.g. Son" /></div>
              <div>
                <Label>Type</Label>
                <Select value={form.type} onValueChange={v => setForm({ ...form, type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CONTACT_TYPE_OPTIONS.map(o => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div><Label>Phone</Label><Input value={form.phone} onChange={f("phone")} /></div>
            <div><Label>Email</Label><Input type="email" value={form.email} onChange={f("email")} /></div>
            {hasNotesColumn && (
              <div><Label>Notes</Label><Textarea value={form.notes} onChange={f("notes")} rows={3} maxLength={2000} placeholder="e.g. Best time to call, who to ask for" /></div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate(form)} disabled={!form.name || saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}