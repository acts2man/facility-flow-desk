import React, { useState, useRef, useLayoutEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { Badge } from "@/components/ui/badge";
import { Plus, Pencil, Trash2, Mail, Phone, Download, Building2 } from "lucide-react";
import { listAll } from "@/lib/paginatedFetch";
import ContactResidents from "@/components/billing/ContactResidents";
import HomesByContactDialog from "@/components/billing/HomesByContactDialog";
import { exportCSV } from "@/lib/reportExporters";
import {
  CSV_HEADERS,
  buildResidentsByContact,
  csvRowsForAllPayeeServices,
  homesByContact,
  visibleRows,
} from "@/lib/billingContactResidents";

const CONTACT_TYPES = [
  { value: "payee_service", label: "Payee Service" },
  { value: "fiduciary", label: "Fiduciary" },
  { value: "family", label: "Family" },
  { value: "resident", label: "Resident" },
  { value: "other", label: "Other" },
];

const TYPE_COLORS = {
  payee_service: "bg-blue-50 text-blue-700",
  fiduciary: "bg-purple-50 text-purple-700",
  family: "bg-emerald-50 text-emerald-700",
  resident: "bg-amber-50 text-amber-700",
  other: "bg-gray-100 text-gray-700",
};

const empty = {
  name: "",
  type: "other",
  email: "",
  phone: "",
  status: "active",
  notes: "",
};

// Blank notes are stored as NULL (same as a contact that never had notes).
const notesForSave = (notes) => (notes && notes.trim() ? notes : null);

// Card notes: wrapped, small gray text, ~6 lines, then a "Show more" toggle.
function ContactNotes({ notes }) {
  const ref = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !expanded) setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [notes, expanded]);

  if (!notes || !notes.trim()) return null;
  return (
    <div className="pt-1">
      <p
        ref={ref}
        className={`text-xs text-gray-500 whitespace-pre-wrap break-words ${expanded ? "" : "line-clamp-6"}`}
      >
        {notes}
      </p>
      {(overflows || expanded) && (
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          className="text-xs text-primary hover:underline mt-0.5"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

export default function BillingContactDirectory() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(empty);

  const { data: contacts = [], isLoading } = useQuery({
    queryKey: ["billing-contacts"],
    queryFn: () => base44.entities.BillingContact.list("name"),
  });

  // Which residents bill to each contact. Read-only: these three fetches feed
  // the "Residents (N)" block and the exports, and nothing else on the page.
  // listAll() pages past the silent 1,000-row PostgREST cap (CLAUDE.md §15) and
  // returns [] when an entity doesn't resolve, so a card still renders if one
  // of them fails.
  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["billing-profiles", "for-contact-directory"],
    queryFn: () => listAll("BillingProfile"),
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "for-contact-directory"],
    queryFn: () => listAll("Resident"),
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", "for-contact-directory"],
    queryFn: () => listAll("Facility"),
  });

  // One page-level toggle, so every card's N, the Homes line and all three
  // exports agree about which residents are in scope.
  const [showPast, setShowPast] = useState(false);

  const residentsByContact = useMemo(
    () => buildResidentsByContact({ billingProfiles, residents, facilities }),
    [billingProfiles, residents, facilities],
  );

  const [homesOpen, setHomesOpen] = useState(false);
  const homeGroups = useMemo(
    () => homesByContact(contacts, residentsByContact, showPast),
    [contacts, residentsByContact, showPast],
  );
  const payeeServiceCount = contacts.filter(c => c.type === "payee_service").length;

  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: "Copied" });
    } catch {
      toast({ title: "Could not copy", description: "Your browser blocked clipboard access." });
    }
  };

  const downloadAllPayeeServices = () =>
    exportCSV({
      filename: "payee-service-residents",
      headers: CSV_HEADERS,
      rows: csvRowsForAllPayeeServices(contacts, residentsByContact, showPast),
    });

  const saveMutation = useMutation({
    mutationFn: async (data) => {
      if (!editing) {
        // Hard duplicate check: block if same email already exists
        const normalizedEmail = (data.email || "").toLowerCase().trim();
        if (normalizedEmail) {
          const existing = contacts.find(c => c.email && c.email.toLowerCase().trim() === normalizedEmail);
          if (existing) {
            throw new Error(`A contact with email "${data.email}" already exists: ${existing.name}`);
          }
        }
        // Soft duplicate check: same name + type
        const normalizedName = data.name.trim().toLowerCase();
        const nameDupe = contacts.find(c =>
          c.type === data.type &&
          c.name && c.name.trim().toLowerCase() === normalizedName
        );
        if (nameDupe) {
          throw new Error(`A contact named "${nameDupe.name}" (${nameDupe.type}) already exists in the directory.`);
        }
      }
      const payload = { ...data, name: data.name.trim(), email: (data.email || "").toLowerCase().trim() || undefined, notes: notesForSave(data.notes) };
      return editing
        ? base44.entities.BillingContact.update(editing.id, payload)
        : base44.entities.BillingContact.create(payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["billing-contacts"] });
      setOpen(false);
      setEditing(null);
      setForm(empty);
      toast({ title: editing ? "Contact updated" : "Contact added" });
    },
    onError: (err) => toast({ title: editing ? "Cannot Update Contact" : "Cannot Add Contact", description: err.message }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.BillingContact.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["billing-contacts"] });
      toast({ title: "Contact deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const openNew = () => {
    setEditing(null);
    setForm(empty);
    setOpen(true);
  };

  const openEdit = (contact) => {
    setEditing(contact);
    setForm({
      name: contact.name || "",
      type: contact.type || "other",
      email: contact.email || "",
      phone: contact.phone || "",
      status: contact.status || "active",
      notes: contact.notes || "",
    });
    setOpen(true);
  };

  return (
    <div className="min-h-screen bg-background p-6 max-md:p-0">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between max-md:flex-col max-md:items-start max-md:gap-3">
          <div>
            <h1 className="text-3xl font-bold max-md:text-2xl">Billing Contacts Directory</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Manage reusable billing contacts for invoice delivery and collections
            </p>
          </div>
          <Button onClick={openNew}>
            <Plus className="w-4 h-4 mr-2" />
            Add Contact
          </Button>
        </div>

        {/* Scope + payee service exports. Display only — nothing here writes. */}
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={showPast}
              onChange={e => setShowPast(e.target.checked)}
              className="h-4 w-4 rounded border-input"
            />
            Show discharged/deceased
          </label>
          <div className="flex flex-wrap gap-2 ml-auto">
            <Button variant="outline" size="sm" onClick={() => setHomesOpen(true)}>
              <Building2 className="w-3.5 h-3.5 mr-2" />
              Homes by contact
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={downloadAllPayeeServices}
              disabled={payeeServiceCount === 0}
            >
              <Download className="w-3.5 h-3.5 mr-2" />
              Download all payee services
            </Button>
          </div>
        </div>

        {isLoading ? (
          <div className="flex justify-center py-8">
            <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : contacts.length === 0 ? (
          <Card>
            <CardContent className="pt-6 text-center py-8">
              <p className="text-sm text-muted-foreground mb-4">No billing contacts yet</p>
              <Button onClick={openNew} variant="outline">
                <Plus className="w-4 h-4 mr-2" />
                Create First Contact
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4">
            {contacts.map((contact) => (
              <Card key={contact.id} className="hover:shadow-md transition-shadow">
                <CardContent className="pt-6">
                  <div className="flex items-start justify-between gap-4 max-md:gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-2 flex-wrap">
                        <p className="text-lg font-semibold break-words min-w-0">{contact.name}</p>
                        <Badge className={`text-xs ${TYPE_COLORS[contact.type] || ""}`}>
                          {CONTACT_TYPES.find(t => t.value === contact.type)?.label || contact.type}
                        </Badge>
                        {contact.status === "inactive" && (
                          <Badge variant="outline" className="text-xs bg-gray-100">Inactive</Badge>
                        )}
                      </div>
                      <div className="space-y-1 text-sm text-muted-foreground">
                        {contact.email && (
                          <div className="flex items-center gap-2">
                            <Mail className="w-3.5 h-3.5 shrink-0" />
                            <a href={`mailto:${contact.email}`} className="text-primary hover:underline min-w-0 break-all">
                              {contact.email}
                            </a>
                          </div>
                        )}
                        {contact.phone && (
                          <div className="flex items-center gap-2">
                            <Phone className="w-3.5 h-3.5" />
                            <a href={`tel:${contact.phone}`} className="text-primary hover:underline">
                              {contact.phone}
                            </a>
                          </div>
                        )}
                        <ContactNotes notes={contact.notes} />
                      </div>
                      <ContactResidents
                        contact={contact}
                        rows={visibleRows(residentsByContact[contact.id], showPast)}
                        showPast={showPast}
                        onCopy={copyText}
                      />
                    </div>
                    <div className="flex gap-2 shrink-0 max-md:flex-col">
                      <Button
                        variant="outline"
                        size="icon"
                        aria-label={`Edit ${contact.name}`}
                        onClick={() => openEdit(contact)}
                        className="h-8 w-8"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete ${contact.name}`}
                        onClick={() => {
                          if (window.confirm(`Delete "${contact.name}"?`)) {
                            deleteMutation.mutate(contact.id);
                          }
                        }}
                        className="h-8 w-8 text-destructive hover:bg-destructive/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      <HomesByContactDialog
        open={homesOpen}
        onOpenChange={setHomesOpen}
        groups={homeGroups}
        showPast={showPast}
        onCopy={copyText}
      />

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Contact" : "Add Billing Contact"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Name *</Label>
              <Input
                value={form.name}
                onChange={e => setForm({ ...form, name: e.target.value })}
                placeholder="CEPS, John Smith, etc."
                className="mt-1"
              />
            </div>
            <div>
              <Label>Type *</Label>
              <Select value={form.type} onValueChange={v => setForm({ ...form, type: v })}>
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CONTACT_TYPES.map(t => (
                    <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Email</Label>
              <Input
                type="email"
                value={form.email}
                onChange={e => setForm({ ...form, email: e.target.value })}
                placeholder="billing@contact.com"
                className="mt-1"
              />
            </div>
            <div>
              <Label>Phone</Label>
              <Input
                type="tel"
                value={form.phone}
                onChange={e => setForm({ ...form, phone: e.target.value })}
                placeholder="+1-555-0000"
                className="mt-1"
              />
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea
                value={form.notes}
                onChange={e => setForm({ ...form, notes: e.target.value })}
                placeholder="Optional"
                rows={4}
                className="mt-1"
              />
            </div>
            <div>
              <Label>Status</Label>
              <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              onClick={() => saveMutation.mutate(form)}
              disabled={!form.name || !form.type || saveMutation.isPending}
            >
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}