import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Search, Mail, Phone, MoreHorizontal, X, Trash2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { format } from "date-fns";
import ContactFormDialog from "./ContactFormDialog";
import ContactDetailPanel from "./ContactDetailPanel";

function initials(c) {
  const f = c.first_name?.[0] || "";
  const l = c.last_name?.[0] || "";
  return (f + l).toUpperCase() || "?";
}

const AVATAR_COLORS = [
  "bg-blue-500","bg-green-500","bg-purple-500","bg-amber-500",
  "bg-rose-500","bg-cyan-500","bg-indigo-500","bg-teal-500"
];
function avatarColor(id = "") {
  let n = 0;
  for (const c of id) n += c.charCodeAt(0);
  return AVATAR_COLORS[n % AVATAR_COLORS.length];
}

export default function ContactsTab({ onViewContactConversations }) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editContact, setEditContact] = useState(null);
  const [selectedContact, setSelectedContact] = useState(null);
  const [page, setPage] = useState(1);
  const [openMenuId, setOpenMenuId] = useState(null);
  const PAGE_SIZE = 20;

  const { data: contacts = [], isLoading } = useQuery({
    queryKey: ["communication-contacts"],
    queryFn: () => base44.entities.CommunicationContact.list("-last_activity_at", 500),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.CommunicationContact.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["communication-contacts"] });
      if (selectedContact?.id === editContact?.id) setSelectedContact(null);
    },
  });

  const filtered = useMemo(() => {
    if (!search.trim()) return contacts;
    const q = search.toLowerCase().trim();
    return contacts.filter(c => {
      const fullName = `${c.first_name || ""} ${c.last_name || ""}`.trim().toLowerCase();
      if (fullName && fullName.includes(q)) return true;
      if (c.email && c.email.toLowerCase().includes(q)) return true;
      if (c.phone && c.phone.toLowerCase().includes(q)) return true;
      if (c.company && c.company.toLowerCase().includes(q)) return true;
      return false;
    });
  }, [contacts, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  function openAdd() { setEditContact(null); setShowForm(true); }
  function openEdit(c) { setEditContact(c); setShowForm(true); }

  return (
    <div className="flex h-full min-h-0">
      {/* Main Table */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between gap-4 shrink-0 bg-card">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold text-foreground">Contacts</h2>
            <span className="text-sm text-muted-foreground">{contacts.length} Contacts</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
              <Input
                value={search}
                onChange={e => { setSearch(e.target.value); setPage(1); }}
                placeholder="Search Contacts"
                className="pl-8 h-8 w-56 text-sm"
              />
            </div>
            <Button size="sm" onClick={openAdd} className="gap-1.5">
              <Plus className="w-3.5 h-3.5" /> Add Contact
            </Button>
          </div>
        </div>

        {/* Table */}
        <div className="flex-1 overflow-y-auto" onClick={() => setOpenMenuId(null)}>
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted/70 backdrop-blur z-10 border-b border-border">
              <tr>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-muted-foreground w-8">
                  <input type="checkbox" className="rounded border-border" />
                </th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-muted-foreground">Contact name</th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-muted-foreground">Phone</th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-muted-foreground">Email</th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-muted-foreground">Business name</th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-muted-foreground">Created</th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-muted-foreground">Last activity</th>
                <th className="text-left px-4 py-2.5 text-xs font-semibold text-muted-foreground">Tags</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr><td colSpan={9} className="text-center py-12 text-muted-foreground text-sm">Loading contacts…</td></tr>
              ) : paginated.length === 0 ? (
                <tr><td colSpan={9} className="text-center py-12 text-muted-foreground text-sm">
                  {search ? "No contacts match your search" : "No contacts yet — click + Add Contact to get started"}
                </td></tr>
              ) : paginated.map(c => (
                <tr
                  key={c.id}
                  onClick={() => setSelectedContact(c)}
                  className={`border-b border-border/60 hover:bg-muted/40 cursor-pointer transition-colors ${selectedContact?.id === c.id ? "bg-primary/5" : ""}`}
                >
                  <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                    <input type="checkbox" className="rounded border-border" />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <div className={`w-7 h-7 rounded-full ${avatarColor(c.id)} text-white text-xs font-bold flex items-center justify-center shrink-0`}>
                        {initials(c)}
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onViewContactConversations && c.thread_ids?.length > 0) {
                            onViewContactConversations(c);
                          }
                        }}
                        className="font-medium text-primary hover:underline text-left"
                      >
                        {c.first_name || c.last_name ? `${c.first_name || ""} ${c.last_name || ""}`.trim() : <span className="text-muted-foreground">—</span>}
                      </button>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {c.phone ? <span className="flex items-center gap-1"><Phone className="w-3 h-3 shrink-0" />{c.phone}</span> : "—"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground max-w-[180px] truncate">
                    {c.email ? <span className="flex items-center gap-1"><Mail className="w-3 h-3 shrink-0" /><span className="truncate">{c.email}</span></span> : "—"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{c.company || "—"}</td>
                  <td className="px-4 py-3 text-muted-foreground text-xs">
                    {c.created_date ? format(new Date(c.created_date), "MMM d, yyyy") : "—"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground text-xs">
                    {c.last_activity_at ? format(new Date(c.last_activity_at), "MMM d") : "—"}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {(c.tags || []).slice(0, 2).map(tag => (
                        <Badge key={tag} variant="secondary" className="text-xs px-1.5 py-0">{tag}</Badge>
                      ))}
                      {(c.tags || []).length > 2 && (
                        <Badge variant="outline" className="text-xs px-1.5 py-0">+{c.tags.length - 2}</Badge>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 relative" onClick={e => e.stopPropagation()}>
                    <button
                      onClick={() => setOpenMenuId(openMenuId === c.id ? null : c.id)}
                      className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                    {openMenuId === c.id && (
                      <div className="absolute right-0 top-8 z-50 w-36 bg-card border border-border rounded-lg shadow-lg py-1 text-sm">
                        <button
                          onClick={() => { openEdit(c); setOpenMenuId(null); }}
                          className="w-full flex items-center gap-2 px-3 py-2 hover:bg-muted text-foreground text-left"
                        >
                          <Pencil className="w-3.5 h-3.5" /> Edit
                        </button>
                        <button
                          onClick={() => {
                            if (window.confirm(`Delete contact "${c.first_name} ${c.last_name}"? This cannot be undone.`)) {
                              deleteMutation.mutate(c.id);
                              setOpenMenuId(null);
                              if (selectedContact?.id === c.id) setSelectedContact(null);
                            }
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 hover:bg-destructive/10 text-destructive text-left"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Delete
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="px-6 py-3 border-t border-border flex items-center justify-between text-sm text-muted-foreground shrink-0 bg-card">
          <span>Page {page} of {totalPages}</span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}>Prev</Button>
            <span className="px-2 font-medium text-foreground">{page}</span>
            <Button variant="outline" size="sm" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}>Next</Button>
          </div>
        </div>
      </div>

      {/* Right Detail Panel */}
      {selectedContact && (
        <div className="w-[300px] shrink-0 border-l border-border bg-card overflow-y-auto flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <span className="text-sm font-semibold text-foreground">Contact Details</span>
            <button onClick={() => setSelectedContact(null)} className="p-1 rounded hover:bg-muted text-muted-foreground">
              <X className="w-4 h-4" />
            </button>
          </div>
          <ContactDetailPanel
            contact={selectedContact}
            onEdit={() => openEdit(selectedContact)}
            onDelete={() => { deleteMutation.mutate(selectedContact.id); setSelectedContact(null); }}
            onViewConversations={
              onViewContactConversations && selectedContact?.thread_ids?.length > 0
                ? () => onViewContactConversations(selectedContact)
                : undefined
            }
          />
        </div>
      )}

      {/* Add/Edit Dialog */}
      {showForm && (
        <ContactFormDialog
          contact={editContact}
          onClose={() => setShowForm(false)}
          onSaved={() => {
            setShowForm(false);
            qc.invalidateQueries({ queryKey: ["communication-contacts"] });
          }}
        />
      )}
    </div>
  );
}