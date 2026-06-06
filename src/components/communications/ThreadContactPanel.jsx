import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, X, Plus, Edit2, Check, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";

const AVATAR_COLORS = [
  "bg-blue-500","bg-emerald-500","bg-purple-500","bg-amber-500","bg-rose-500","bg-cyan-500","bg-indigo-500","bg-teal-500"
];
function avatarColor(str = "") {
  let n = 0; for (const c of str) n += c.charCodeAt(0);
  return AVATAR_COLORS[n % AVATAR_COLORS.length];
}

function EditableFieldRow({ label, value, fieldName, isEditing, editValue, onEditStart, onEditChange, onEditSave, onEditCancel, placeholder = "--" }) {
  if (isEditing) {
    return (
      <div className="py-2.5 border-b border-border/50 last:border-0">
        <p className="text-[11px] text-muted-foreground mb-0.5">{label}</p>
        <div className="flex items-center gap-2">
          <Input
            value={editValue}
            onChange={e => onEditChange(e.target.value)}
            placeholder={placeholder}
            className="h-7 text-sm flex-1"
            autoFocus
          />
          <button onClick={onEditSave} className="p-1 rounded hover:bg-muted text-green-600">
            <Check className="w-3.5 h-3.5" />
          </button>
          <button onClick={onEditCancel} className="p-1 rounded hover:bg-muted text-muted-foreground">
            <XCircle className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="py-2.5 border-b border-border/50 last:border-0 flex items-center justify-between group">
      <div className="flex-1">
        <p className="text-[11px] text-muted-foreground mb-0.5">{label}</p>
        <p className={`text-sm ${value ? "text-foreground font-medium" : "text-muted-foreground/50"}`}>
          {value || placeholder}
        </p>
      </div>
      <button
        onClick={() => onEditStart(value || "")}
        className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
      >
        <Edit2 className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export default function ThreadContactPanel({ thread }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [activeSection, setActiveSection] = useState("all"); // "all" | "dnd" | "actions"
  const [linkedType, setLinkedType] = useState(null);
  const [linkedRecord, setLinkedRecord] = useState(null);
  const [linkSearch, setLinkSearch] = useState("");
  const [linkResults, setLinkResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [editingField, setEditingField] = useState(null);
  const [editValues, setEditValues] = useState({});

  // Prefer the linked CommunicationContact on the thread
  const { data: contact } = useQuery({
    queryKey: ["comm-contact", thread?.contact_id],
    queryFn: () => base44.entities.CommunicationContact.filter({ id: thread.contact_id }),
    enabled: !!thread?.contact_id,
    select: (res) => res[0] || null,
  });

  // Save contact field mutation
  const saveContactMutation = useMutation({
    mutationFn: async ({ field, value }) => {
      if (!contact?.id) throw new Error("No contact to save");
      await base44.entities.CommunicationContact.update(contact.id, { [field]: value });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["comm-contact", thread?.contact_id] });
      toast({ title: "Saved", description: "Contact updated" });
      setEditingField(null);
      setEditValues({});
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Fallback: first inbound message if no contact linked yet
  const { data: messages = [] } = useQuery({
    queryKey: ["thread-messages-contact", thread?.id],
    queryFn: () => base44.entities.CommunicationMessage.filter(
      { thread_id: thread.id, direction: "inbound" }, "created_date", 10
    ),
    enabled: !!thread?.id && !thread?.contact_id,
  });

  const firstInbound = messages[0] || null;
  const contactEmail = contact?.email || firstInbound?.from_email || null;
  const rawContactName = contact
    ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim()
    : (firstInbound?.from_name || null);
  const isNameJustEmail = !rawContactName || rawContactName === contactEmail || rawContactName.includes("@");
  const contactName = isNameJustEmail ? (contactEmail || "Unknown") : rawContactName;

  // Auto-match to resident/lead by email
  useEffect(() => {
    if (!contactEmail) return;
    const run = async () => {
      const [residents, leads] = await Promise.all([
        base44.entities.Resident.list("last_name", 500),
        base44.entities.Lead.list("-created_date", 200),
      ]);
      const email = contactEmail.toLowerCase();
      const r = residents.find(x => x.responsible_party_email?.toLowerCase() === email);
      if (r) { setLinkedRecord(r); setLinkedType("resident"); return; }
      const l = leads.find(x => x.email?.toLowerCase() === email);
      if (l) { setLinkedRecord(l); setLinkedType("lead"); }
    };
    run().catch(() => {});
  }, [contactEmail]);

  // Search for manual linking
  useEffect(() => {
    if (!linkSearch.trim() || !linkedType) { setLinkResults([]); return; }
    const timer = setTimeout(async () => {
      setSearching(true);
      const q = linkSearch.toLowerCase();
      try {
        if (linkedType === "resident") {
          const results = await base44.entities.Resident.list("-created_date", 300);
          setLinkResults(results.filter(r => `${r.first_name} ${r.last_name}`.toLowerCase().includes(q)).slice(0, 6));
        } else {
          const results = await base44.entities.Lead.list("-created_date", 200);
          setLinkResults(results.filter(r => `${r.first_name} ${r.last_name}`.toLowerCase().includes(q)).slice(0, 6));
        }
      } finally { setSearching(false); }
    }, 300);
    return () => clearTimeout(timer);
  }, [linkSearch, linkedType]);

  const initials = contactName.split(" ").slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Header */}
      <div className="px-4 py-4 border-b border-border">
        <div className="flex items-center gap-3 mb-3">
          <div className={`w-10 h-10 rounded-full ${avatarColor(contactName)} text-white font-bold text-sm flex items-center justify-center shrink-0`}>
            {initials}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-foreground truncate">{contactName}</p>
            {contactEmail && <p className="text-xs text-muted-foreground truncate">{contactEmail}</p>}
          </div>
          {linkedRecord && (
            <a
              href={linkedType === "resident" ? `/residents/${linkedRecord.id}` : `/leads/${linkedRecord.id}`}
              className="text-muted-foreground hover:text-foreground transition-colors shrink-0"
            >
              <ExternalLink className="w-4 h-4" />
            </a>
          )}
        </div>

        {/* Owner / Followers row */}
        <div className="flex gap-4 text-xs">
          <div>
            <p className="text-muted-foreground mb-1">Owner</p>
            <span className="flex items-center gap-1 text-foreground/70 border border-border rounded px-2 py-0.5">
              Unassigned
            </span>
          </div>
          <div>
            <p className="text-muted-foreground mb-1">Followers</p>
            <span className="flex items-center gap-1 text-muted-foreground border border-border rounded px-2 py-0.5">
              <Plus className="w-3 h-3" />
            </span>
          </div>
        </div>
      </div>

      {/* Section tabs */}
      <div className="flex border-b border-border shrink-0">
        {["all", "dnd", "actions"].map(s => (
          <button
            key={s}
            onClick={() => setActiveSection(s)}
            className={`flex-1 py-2 text-xs font-medium capitalize transition-colors border-b-2
              ${activeSection === s ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {s === "dnd" ? "DND" : s.charAt(0).toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>

      {/* Contact fields */}
      {activeSection === "all" && (
        <div className="px-4 py-2 flex-1">
          {/* Tags */}
          <div className="py-2.5 border-b border-border/50 flex items-center justify-between">
            <p className="text-[11px] text-muted-foreground">Tags</p>
            <button className="text-xs text-primary flex items-center gap-0.5">
              <Plus className="w-3 h-3" />
            </button>
          </div>

          {/* Collapsible Contact section */}
          <div className="mt-2">
            <div className="flex items-center justify-between py-1.5">
              <p className="text-xs font-semibold text-foreground">Contact</p>
            </div>
            {contact && (
              <>
                <EditableFieldRow
                  label="First name"
                  value={contact.first_name}
                  fieldName="first_name"
                  isEditing={editingField === "first_name"}
                  editValue={editValues.first_name ?? contact.first_name ?? ""}
                  onEditStart={(val) => { setEditingField("first_name"); setEditValues({ first_name: val }); }}
                  onEditChange={(val) => setEditValues({ ...editValues, first_name: val })}
                  onEditSave={() => saveContactMutation.mutate({ field: "first_name", value: editValues.first_name })}
                  onEditCancel={() => { setEditingField(null); setEditValues({}); }}
                />
                <EditableFieldRow
                  label="Last name"
                  value={contact.last_name}
                  fieldName="last_name"
                  isEditing={editingField === "last_name"}
                  editValue={editValues.last_name ?? contact.last_name ?? ""}
                  onEditStart={(val) => { setEditingField("last_name"); setEditValues({ last_name: val }); }}
                  onEditChange={(val) => setEditValues({ ...editValues, last_name: val })}
                  onEditSave={() => saveContactMutation.mutate({ field: "last_name", value: editValues.last_name })}
                  onEditCancel={() => { setEditingField(null); setEditValues({}); }}
                />
                <EditableFieldRow
                  label="Email"
                  value={contact.email}
                  fieldName="email"
                  isEditing={editingField === "email"}
                  editValue={editValues.email ?? contact.email ?? ""}
                  onEditStart={(val) => { setEditingField("email"); setEditValues({ email: val }); }}
                  onEditChange={(val) => setEditValues({ ...editValues, email: val })}
                  onEditSave={() => saveContactMutation.mutate({ field: "email", value: editValues.email })}
                  onEditCancel={() => { setEditingField(null); setEditValues({}); }}
                />
                <EditableFieldRow
                  label="Phone"
                  value={contact.phone}
                  fieldName="phone"
                  isEditing={editingField === "phone"}
                  editValue={editValues.phone ?? contact.phone ?? ""}
                  onEditStart={(val) => { setEditingField("phone"); setEditValues({ phone: val }); }}
                  onEditChange={(val) => setEditValues({ ...editValues, phone: val })}
                  onEditSave={() => saveContactMutation.mutate({ field: "phone", value: editValues.phone })}
                  onEditCancel={() => { setEditingField(null); setEditValues({}); }}
                />
                <EditableFieldRow
                  label="Company"
                  value={contact.company}
                  fieldName="company"
                  isEditing={editingField === "company"}
                  editValue={editValues.company ?? contact.company ?? ""}
                  onEditStart={(val) => { setEditingField("company"); setEditValues({ company: val }); }}
                  onEditChange={(val) => setEditValues({ ...editValues, company: val })}
                  onEditSave={() => saveContactMutation.mutate({ field: "company", value: editValues.company })}
                  onEditCancel={() => { setEditingField(null); setEditValues({}); }}
                />
              </>
            )}
          </div>

          {/* Linked Record */}
          <div className="mt-3 pt-3 border-t border-border">
            <p className="text-xs font-semibold text-foreground mb-2">Linked Record</p>
            {linkedRecord ? (
              <div className="p-2.5 rounded-lg bg-primary/5 border border-primary/20 flex items-start justify-between">
                <div>
                  <p className="text-xs font-semibold text-foreground">{linkedRecord.first_name} {linkedRecord.last_name}</p>
                  <Badge variant="outline" className="text-xs mt-1 capitalize">{linkedType}</Badge>
                </div>
                <div className="flex gap-1">
                  <a href={linkedType === "resident" ? `/residents/${linkedRecord.id}` : `/leads/${linkedRecord.id}`}
                    className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground">
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                  <button onClick={() => { setLinkedRecord(null); setLinkedType(null); }}
                    className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-destructive">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ) : (
              <div>
                {!linkedType ? (
                  <div className="flex gap-2">
                    <button onClick={() => setLinkedType("resident")}
                      className="flex-1 py-1.5 rounded border border-dashed border-border text-xs text-muted-foreground hover:border-primary hover:text-primary transition-colors">
                      + Resident
                    </button>
                    <button onClick={() => setLinkedType("lead")}
                      className="flex-1 py-1.5 rounded border border-dashed border-border text-xs text-muted-foreground hover:border-primary hover:text-primary transition-colors">
                      + Lead
                    </button>
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs text-muted-foreground">Search {linkedType}s</span>
                      <button onClick={() => { setLinkedType(null); setLinkSearch(""); setLinkResults([]); }}
                        className="text-muted-foreground hover:text-foreground"><X className="w-3 h-3" /></button>
                    </div>
                    <input
                      autoFocus
                      value={linkSearch}
                      onChange={e => setLinkSearch(e.target.value)}
                      placeholder="Search by name…"
                      className="w-full px-2.5 py-1.5 text-xs border border-border rounded-md outline-none focus:ring-1 focus:ring-ring bg-background"
                    />
                    {searching && <p className="text-xs text-muted-foreground mt-1">Searching…</p>}
                    {linkResults.length > 0 && (
                      <div className="mt-1 border border-border rounded-md overflow-hidden">
                        {linkResults.map(r => (
                          <button key={r.id}
                            onClick={() => { setLinkedRecord(r); setLinkSearch(""); setLinkResults([]); }}
                            className="w-full text-left px-2.5 py-1.5 text-xs hover:bg-muted transition-colors border-b border-border last:border-0">
                            {r.first_name} {r.last_name}
                            {r.status && <span className="ml-1 text-muted-foreground">· {r.status.replace(/_/g, " ")}</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {activeSection === "dnd" && (
        <div className="px-4 py-6 text-center text-xs text-muted-foreground">
          <p className="font-medium text-foreground mb-1">Do Not Disturb</p>
          <p>Configure DND settings for this contact to stop automated messages.</p>
        </div>
      )}

      {activeSection === "actions" && (
        <div className="px-4 py-4 space-y-2">
          <p className="text-xs font-semibold text-foreground mb-3">Quick Actions</p>
          <button className="w-full text-left px-3 py-2 rounded-lg border border-border hover:bg-muted text-sm text-foreground transition-colors">
            Add Note
          </button>
          <button className="w-full text-left px-3 py-2 rounded-lg border border-border hover:bg-muted text-sm text-foreground transition-colors">
            Schedule Follow-up
          </button>
          <button className="w-full text-left px-3 py-2 rounded-lg border border-border hover:bg-muted text-sm text-foreground transition-colors">
            Mark as Resolved
          </button>
        </div>
      )}
    </div>
  );
}