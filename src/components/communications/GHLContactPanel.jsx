import React, { useState, useEffect } from "react";
import { makeUserVisibility } from "@/lib/userVisibility";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ExternalLink, Plus, Edit2, Check, XCircle, X, Phone, MessageSquare,
  StickyNote, UserCheck, Users,
} from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { Switch } from "@/components/ui/switch";
import { DEPARTMENT_COLORS, pickDepartmentColorForString, getDepartmentLabel } from "@/lib/departmentColors";
import { resolveContactByEmail } from "@/lib/contactResolution";

function getInitials(name) {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name[0]?.toUpperCase() || "?";
}

function SectionLabel({ children, action }) {
  return (
    <div style={{
      display: "flex", alignItems: "center", justifyContent: "space-between",
      padding: "0.875rem 0 0.4rem",
    }}>
      <span style={{
        fontSize: "0.6875rem", fontWeight: "700", letterSpacing: "0.07em",
        textTransform: "uppercase", color: "hsl(var(--muted-foreground))",
      }}>
        {children}
      </span>
      {action}
    </div>
  );
}

function KeyValueRow({ label, value, onEdit }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(value || "");
  useEffect(() => { setVal(value || ""); }, [value]);

  if (editing) {
    return (
      <div style={{ padding: "0.4rem 0", display: "flex", alignItems: "center", gap: "0.375rem" }}>
        <span style={{ fontSize: "0.75rem", color: "hsl(var(--muted-foreground))", minWidth: "5rem" }}>{label}</span>
        <input
          autoFocus
          value={val}
          onChange={e => setVal(e.target.value)}
          style={{
            flex: 1, fontSize: "0.75rem", padding: "0.2rem 0.4rem",
            border: "1px solid hsl(var(--border))", borderRadius: "0.3rem",
            background: "hsl(var(--background))", color: "hsl(var(--foreground))",
            outline: "none",
          }}
        />
        <button onClick={() => { onEdit(val); setEditing(false); }} style={{ padding: "0.2rem", background: "none", border: "none", cursor: "pointer", color: "#16a34a" }}>
          <Check style={{ width: "0.8125rem", height: "0.8125rem" }} />
        </button>
        <button onClick={() => { setVal(value || ""); setEditing(false); }} style={{ padding: "0.2rem", background: "none", border: "none", cursor: "pointer", color: "hsl(var(--muted-foreground))" }}>
          <XCircle style={{ width: "0.8125rem", height: "0.8125rem" }} />
        </button>
      </div>
    );
  }

  return (
    <div
      className="group"
      style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "0.4rem 0", gap: "0.5rem",
      }}
    >
      <span style={{ fontSize: "0.75rem", color: "hsl(var(--muted-foreground))" }}>{label}</span>
      <div style={{ display: "flex", alignItems: "center", gap: "0.25rem", minWidth: 0, flex: "0 1 auto" }}>
        <span style={{
          fontSize: "0.75rem", color: value ? "hsl(var(--foreground))" : "hsl(var(--muted-foreground)/0.5)",
          fontWeight: value ? "500" : "400", textAlign: "right",
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        }}>
          {value || "—"}
        </span>
        {onEdit && (
          <button
            onClick={() => setEditing(true)}
            className="opacity-0 group-hover:opacity-100"
            style={{ padding: "0.15rem", background: "none", border: "none", cursor: "pointer", color: "hsl(var(--muted-foreground))", transition: "opacity 0.15s", flexShrink: 0 }}
          >
            <Edit2 style={{ width: "0.7rem", height: "0.7rem" }} />
          </button>
        )}
      </div>
    </div>
  );
}

function CreateContactInline({ thread, onCreated, qc, toast }) {
  const [form, setForm] = useState({ first_name: "", last_name: "", email: "", phone: "" });
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!form.first_name.trim() && !form.email.trim()) {
      toast({ title: "Please enter at least a name or email", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const contact = await base44.entities.CommunicationContact.create({
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        source: "manual",
      });
      await base44.entities.CommunicationThread.update(thread.id, { contact_id: contact.id });
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-personal"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-team"] });
      qc.invalidateQueries({ queryKey: ["comm-contact", thread?.contact_id] });
      qc.invalidateQueries({ queryKey: ["comm-contact", contact.id] });
      onCreated();
      toast({ title: "Contact created and linked" });
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const inputStyle = {
    width: "100%", padding: "0.3rem 0.5rem", fontSize: "0.75rem",
    border: "1px solid hsl(var(--border))", borderRadius: "0.3rem",
    background: "hsl(var(--background))", outline: "none", boxSizing: "border-box",
    color: "hsl(var(--foreground))", marginBottom: "0.375rem",
  };

  return (
    <div style={{ padding: "0.5rem 0" }}>
      <p style={{ fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))", marginBottom: "0.5rem" }}>
        No contact linked — create one:
      </p>
      <input style={inputStyle} placeholder="First name" value={form.first_name} onChange={e => setForm(f => ({ ...f, first_name: e.target.value }))} />
      <input style={inputStyle} placeholder="Last name" value={form.last_name} onChange={e => setForm(f => ({ ...f, last_name: e.target.value }))} />
      <input style={inputStyle} placeholder="Email" type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
      <input style={inputStyle} placeholder="Phone" value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} />
      <button
        onClick={handleSave}
        disabled={saving}
        style={{
          width: "100%", padding: "0.4rem", borderRadius: "0.375rem",
          background: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))",
          border: "none", cursor: saving ? "not-allowed" : "pointer",
          fontSize: "0.75rem", fontWeight: "600", opacity: saving ? 0.6 : 1,
        }}
      >
        {saving ? "Saving..." : "Create & Link Contact"}
      </button>
    </div>
  );
}

function ActionButton({ icon: Icon, label, onClick, disabled }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: "0.25rem",
        padding: "0.5rem 0.25rem", borderRadius: "0.4rem",
        border: "1px solid hsl(var(--border))", background: "transparent",
        cursor: disabled ? "not-allowed" : "pointer",
        color: disabled ? "hsl(var(--muted-foreground)/0.5)" : "hsl(var(--foreground))",
        fontSize: "0.6875rem", fontWeight: "500",
      }}
    >
      <Icon style={{ width: "0.875rem", height: "0.875rem" }} />
      {label}
    </button>
  );
}

export default function GHLContactPanel({ thread, isInternal, isSupervisor = false, onThreadUpdated }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignSearch, setReassignSearch] = useState("");
  // Resident linking is persisted via thread.resident_id, lead linking via thread.lead_id (migration 20270103110500).
  const [linkSearch, setLinkSearch] = useState("");
  const [linkResults, setLinkResults] = useState([]);
  const [searchType, setSearchType] = useState(null);
  const [dndSms, setDndSms] = useState(false);
  const [dndEmail, setDndEmail] = useState(false);
  const [showDnd, setShowDnd] = useState(false);

  const { data: allUsers = [] } = useQuery({
    queryKey: ["all-users-reassign"],
    queryFn: async () => {
      const res = await base44.functions.invoke("listAllUsers", {});
      return res?.data?.users || [];
    },
    enabled: isSupervisor,
    staleTime: 60000,
  });

  // functional_assignment → case-insensitive role join, used to keep system
  // users (app_manager / it_department) out of the thread-reassign picker.
  const { data: functionalAssignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: () => base44.entities.FunctionalAssignment.list().catch(() => []),
    enabled: isSupervisor,
    staleTime: 5 * 60 * 1000,
  });
  const vis = React.useMemo(() => makeUserVisibility(functionalAssignments), [functionalAssignments]);

  const filteredUsers = vis.visibleUsers(allUsers).filter(u => {
    if (!reassignSearch.trim()) return true;
    const q = reassignSearch.toLowerCase();
    return (
      `${u.first_name || ""} ${u.last_name || ""}`.toLowerCase().includes(q) ||
      u.email?.toLowerCase().includes(q)
    );
  });

  const reassignMutation = useMutation({
    mutationFn: async (userId) => {
      // Goes through the database function: a direct update would hide the row from the person
      // reassigning it, which row security cannot return (migration 20261227060000).
      const { error } = await supabase.rpc("communication_thread_reassign", {
        p_thread_id: thread.id, p_user_id: String(userId),
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast({ title: "Thread reassigned" });
      setReassignOpen(false); setReassignSearch("");
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      if (onThreadUpdated) onThreadUpdated();
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const { data: contact } = useQuery({
    queryKey: ["comm-contact", thread?.contact_id],
    queryFn: () => base44.entities.CommunicationContact.filter({ id: thread.contact_id }),
    enabled: !!thread?.contact_id,
    select: res => res[0] || null,
  });

  // Directory pulls so the panel can show contact info even when the thread
  // hasn't been linked to a CommunicationContact yet (Bug 3).
  const { data: dirUsers = [] } = useQuery({
    queryKey: ["resolution-users"],
    queryFn: async () => {
      const r = await base44.functions.invoke("listInternalChatUsers", {});
      return r?.data?.users || [];
    },
    staleTime: 5 * 60 * 1000,
  });
  const { data: dirCommContacts = [] } = useQuery({
    queryKey: ["resolution-comm-contacts"],
    queryFn: () => base44.entities.CommunicationContact.list("-last_activity_at", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const { data: dirResidentContacts = [] } = useQuery({
    queryKey: ["resolution-resident-contacts"],
    queryFn: () => base44.entities.ResidentContact.list("-created_date", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const { data: dirBillingContacts = [] } = useQuery({
    queryKey: ["resolution-billing-contacts"],
    queryFn: () => base44.entities.BillingContact.list("-created_date", 500).catch(() => []),
    staleTime: 5 * 60 * 1000,
  });

  const saveContact = useMutation({
    mutationFn: async ({ field, value }) => {
      if (!contact?.id) return;
      await base44.entities.CommunicationContact.update(contact.id, { [field]: value });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["comm-contact", thread?.contact_id] });
      toast({ title: "Saved" });
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Fetch the persisted linked resident from thread.resident_id. No more
  // best-guess email matching — the field is the source of truth.
  const { data: linkedResident } = useQuery({
    queryKey: ["residents", "by-thread", thread?.id],
    queryFn: async () => {
      if (!thread?.resident_id) return null;
      const res = await base44.entities.Resident.filter({ id: thread.resident_id });
      return res?.[0] || null;
    },
    enabled: !!thread?.resident_id,
  });

  const { data: linkedLead } = useQuery({
    queryKey: ["leads", "by-thread", thread?.id, thread?.lead_id],
    queryFn: async () => {
      const res = await base44.entities.Lead.filter({ id: thread.lead_id });
      return res?.[0] || null;
    },
    enabled: !!thread?.lead_id,
  });

  const linkLeadMutation = useMutation({
    mutationFn: async (leadId) => {
      await base44.entities.CommunicationThread.update(thread.id, { lead_id: leadId });
    },
    onSuccess: (_data, leadId) => {
      toast({ title: leadId ? "Lead linked" : "Lead unlinked" });
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-personal"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-team"] });
      qc.invalidateQueries({ queryKey: ["lead-threads"] });
      if (onThreadUpdated) onThreadUpdated();
    },
    onError: err => toast({ title: "Failed to update lead link", description: err.message, variant: "destructive" }),
  });

  const linkResidentMutation = useMutation({
    mutationFn: async (residentId) => {
      await base44.entities.CommunicationThread.update(thread.id, { resident_id: residentId });
    },
    onSuccess: (_data, residentId) => {
      toast({ title: "Resident linked" });
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      qc.invalidateQueries({ queryKey: ["residents"] });
      // Also refetch the parent thread so thread.resident_id is updated.
      qc.invalidateQueries({ queryKey: ["comm-threads-personal"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-team"] });
      if (onThreadUpdated) onThreadUpdated();
    },
    onError: err => toast({ title: "Failed to link resident", description: err.message, variant: "destructive" }),
  });

  const unlinkResidentMutation = useMutation({
    mutationFn: async () => {
      await base44.entities.CommunicationThread.update(thread.id, { resident_id: null });
    },
    onSuccess: () => {
      toast({ title: "Resident unlinked" });
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-personal"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-team"] });
      if (onThreadUpdated) onThreadUpdated();
    },
    onError: err => toast({ title: "Failed to unlink", description: err.message, variant: "destructive" }),
  });


  // Linked home (care home / facility). Persisted in communication_thread.facility_id, the same column the visit-correction
  // emails and the timesheet threads already stamp, so the home's Emails tab lists all of them together.
  const [homeSearch, setHomeSearch] = useState("");
  const [homePicking, setHomePicking] = useState(false);
  const { data: allFacilities = [] } = useQuery({
    queryKey: ["facilities", "comm-link-picker"],
    queryFn: () => base44.entities.Facility.list("-created_date", 500).catch(() => []),
    enabled: !!thread && homePicking,
    staleTime: 5 * 60 * 1000,
  });
  const { data: linkedHome } = useQuery({
    queryKey: ["facilities", "by-thread", thread?.facility_id],
    queryFn: async () => {
      const r = await base44.entities.Facility.filter({ id: thread.facility_id });
      return r?.[0] || null;
    },
    enabled: !!thread?.facility_id,
  });
  const homeLabel = (f) => `${f.home_number ? `#${f.home_number} ` : ""}${(f.name || "").replace(/^#\d+\s*/, "").trim()}`;
  const linkHomeMutation = useMutation({
    mutationFn: async (facilityId) => {
      await base44.entities.CommunicationThread.update(thread.id, { facility_id: facilityId });
    },
    onSuccess: (_d, facilityId) => {
      toast({ title: facilityId ? "Home linked" : "Home unlinked" });
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-personal"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-team"] });
      qc.invalidateQueries({ queryKey: ["facility-threads"] });
      if (onThreadUpdated) onThreadUpdated();
    },
    onError: err => toast({ title: "Failed to update home link", description: err.message, variant: "destructive" }),
  });

  // Unified view of "what's linked": the persisted resident, else the persisted lead.
  const linkedRecord = linkedResident || linkedLead || null;
  const linkedType = linkedResident ? "resident" : (linkedLead ? "lead" : null);

  useEffect(() => {
    if (!linkSearch.trim() || !searchType) { setLinkResults([]); return; }
    const t = setTimeout(async () => {
      const q = linkSearch.toLowerCase();
      if (searchType === "resident") {
        const r = await base44.entities.Resident.list("-created_date", 300).catch(() => []);
        setLinkResults(r.filter(x => `${x.first_name} ${x.last_name}`.toLowerCase().includes(q)).slice(0, 6));
      } else {
        const l = await base44.entities.Lead.list("-created_date", 200).catch(() => []);
        setLinkResults(l.filter(x => `${x.first_name} ${x.last_name}`.toLowerCase().includes(q)).slice(0, 6));
      }
    }, 300);
    return () => clearTimeout(t);
  }, [linkSearch, searchType]);

  if (!thread) {
    return (
      <div style={{ padding: "1.5rem", color: "hsl(var(--muted-foreground))", fontSize: "0.8125rem", textAlign: "center" }}>
        <p>Select a conversation to see contact details</p>
      </div>
    );
  }

  if (isInternal) {
    return (
      <div style={{ padding: "1rem", height: "100%", overflowY: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "1rem" }}>
          <Users style={{ width: "1rem", height: "1rem", color: "hsl(var(--muted-foreground))" }} />
          <p style={{ fontSize: "0.875rem", fontWeight: "600", color: "hsl(var(--foreground))" }}>Team Members</p>
        </div>
        <p style={{ fontSize: "0.8125rem", color: "hsl(var(--muted-foreground))" }}>
          Internal conversation — no contact record linked.
        </p>
      </div>
    );
  }

  // Bug 3 fix: when there's no linked CommunicationContact, look the
  // recipient/sender email up across User / ResidentContact / BillingContact
  // so the panel shows real info even before upsertContactForEmail finishes.
  const fallbackEmail = (
    thread.contact_email
    || thread.to_email
    || thread.from_email
    || ""
  ).trim();
  const directoryHit = !contact && fallbackEmail
    ? resolveContactByEmail(fallbackEmail, {
        users: dirUsers,
        communicationContacts: dirCommContacts,
        residentContacts: dirResidentContacts,
        billingContacts: dirBillingContacts,
      })
    : null;

  const contactFullName = contact
    ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim()
    : (directoryHit?.name || null);
  const contactEmail = contact?.email || directoryHit?.email || fallbackEmail || null;
  const isNameEmail = !contactFullName || contactFullName.includes("@");
  const displayName = isNameEmail ? (contactEmail || "Unknown") : contactFullName;
  const initials = getInitials(displayName);
  const avatarColor = thread.department_key && DEPARTMENT_COLORS[thread.department_key]
    ? DEPARTMENT_COLORS[thread.department_key]
    : pickDepartmentColorForString(displayName);
  const subtitle = contact?.contact_type
    ? contact.contact_type.replace(/_/g, " ")
    : directoryHit
      ? (directoryHit.source === "user" ? "Team Member"
        : directoryHit.source === "resident_contact" ? "Resident Contact"
        : directoryHit.source === "billing_contact" ? "Billing Contact"
        : "Contact")
      : (thread.department_key && thread.inbox_type !== "personal"
          ? getDepartmentLabel(thread.department_key)
          : "Contact");

  const tags = contact?.tags || [];
  const owner = thread.assigned_to
    ? (() => {
        const u = allUsers.find(u => u.id === thread.assigned_to || u.email === thread.assigned_to);
        return u ? `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email : "Assigned";
      })()
    : "Unassigned";

  return (
    <div style={{
      display: "flex", flexDirection: "column", height: "100%", overflow: "hidden",
      background: "hsl(var(--card))",
    }}>
      <div style={{ flex: 1, overflowY: "auto", padding: "1rem 1rem 1.5rem" }}>
        {/* Centered avatar + name */}
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center" }}>
          <div style={{
            width: "3.5rem", height: "3.5rem", borderRadius: "9999px",
            background: avatarColor.bg, color: avatarColor.text,
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: "1.125rem", fontWeight: "700",
          }}>
            {initials}
          </div>
          <p style={{
            margin: "0.625rem 0 0", fontSize: "0.875rem", fontWeight: "500",
            color: "hsl(var(--foreground))", textTransform: "capitalize",
          }}>
            {displayName}
          </p>
          <p style={{
            margin: "0.125rem 0 0", fontSize: "0.6875rem",
            color: "hsl(var(--muted-foreground))", textTransform: "capitalize",
          }}>
            {subtitle}
          </p>
        </div>

        {/* 3-button action row */}
        <div style={{ display: "flex", gap: "0.5rem", marginTop: "1rem" }}>
          <ActionButton
            icon={Phone}
            label="Call"
            onClick={() => contact?.phone ? window.open(`tel:${contact.phone}`) : alert("No phone on file")}
            disabled={!contact?.phone}
          />
          <ActionButton
            icon={MessageSquare}
            label="SMS"
            onClick={() => alert("Open SMS in composer")}
            disabled={!contact?.phone}
          />
          <ActionButton
            icon={StickyNote}
            label="Note"
            onClick={() => alert("Add note coming soon")}
          />
        </div>

        {/* Supervisor: Reassign button */}
        {isSupervisor && (
          <div style={{ marginTop: "0.75rem", position: "relative" }}>
            <button
              onClick={() => setReassignOpen(v => !v)}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: "0.375rem",
                padding: "0.4rem 0.75rem", borderRadius: "0.4rem", width: "100%",
                border: "1px solid hsl(var(--border))", background: "transparent",
                color: "hsl(var(--foreground))", fontSize: "0.6875rem", fontWeight: "600", cursor: "pointer",
              }}
            >
              <UserCheck style={{ width: "0.75rem", height: "0.75rem" }} />
              Reassign — Owner: {owner}
            </button>
            {reassignOpen && (
              <div style={{
                position: "absolute", top: "calc(100% + 4px)", left: 0, right: 0,
                background: "hsl(var(--card))", border: "1px solid hsl(var(--border))",
                borderRadius: "0.5rem", boxShadow: "0 4px 16px rgba(0,0,0,0.12)", zIndex: 50, overflow: "hidden",
              }}>
                <div style={{ padding: "0.4rem" }}>
                  <input
                    autoFocus
                    value={reassignSearch}
                    onChange={e => setReassignSearch(e.target.value)}
                    placeholder="Search users..."
                    style={{
                      width: "100%", padding: "0.3rem 0.5rem", fontSize: "0.75rem",
                      border: "1px solid hsl(var(--border))", borderRadius: "0.3rem",
                      background: "hsl(var(--background))", outline: "none", boxSizing: "border-box",
                      color: "hsl(var(--foreground))",
                    }}
                  />
                </div>
                <div style={{ maxHeight: "200px", overflowY: "auto" }}>
                  {filteredUsers.slice(0, 20).map(u => {
                    const name = `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email;
                    return (
                      <button
                        key={u.id}
                        onClick={() => reassignMutation.mutate(u.id)}
                        disabled={reassignMutation.isPending}
                        style={{
                          display: "flex", alignItems: "center", gap: "0.5rem",
                          width: "100%", padding: "0.4rem 0.6rem",
                          background: "transparent", border: "none",
                          borderBottom: "1px solid hsl(var(--border)/0.4)",
                          cursor: "pointer", fontSize: "0.75rem",
                          color: "hsl(var(--foreground))", textAlign: "left",
                        }}
                        onMouseEnter={e => e.currentTarget.style.background = "hsl(var(--muted)/0.6)"}
                        onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <p style={{ margin: 0, fontWeight: "500", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</p>
                          <p style={{ margin: 0, fontSize: "0.625rem", color: "hsl(var(--muted-foreground))", overflow: "hidden", textOverflow: "ellipsis" }}>{u.email}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* DETAILS */}
        <SectionLabel>Details</SectionLabel>
        {contact ? (
          <>
            <KeyValueRow label="First Name" value={contact.first_name} onEdit={v => saveContact.mutate({ field: "first_name", value: v })} />
            <KeyValueRow label="Last Name" value={contact.last_name} onEdit={v => saveContact.mutate({ field: "last_name", value: v })} />
            <KeyValueRow label="Email" value={contact.email} onEdit={v => saveContact.mutate({ field: "email", value: v })} />
            <KeyValueRow label="Phone" value={contact.phone} onEdit={v => saveContact.mutate({ field: "phone", value: v })} />
            <KeyValueRow label="Company" value={contact.company} onEdit={v => saveContact.mutate({ field: "company", value: v })} />
            <KeyValueRow label="Type" value={contact.contact_type} onEdit={v => saveContact.mutate({ field: "contact_type", value: v })} />
            <KeyValueRow label="Source" value={contact.source} onEdit={v => saveContact.mutate({ field: "source", value: v })} />
          </>
        ) : (
          <CreateContactInline thread={thread} onCreated={() => qc.invalidateQueries({ queryKey: ["comm-contact", thread?.contact_id] })} qc={qc} toast={toast} />
        )}

        {/* TAGS */}
        <SectionLabel
          action={
            <button style={{
              fontSize: "0.6875rem", fontWeight: "600", padding: "0.15rem 0.5rem",
              border: "1px dashed hsl(var(--border))", borderRadius: "9999px",
              background: "transparent", color: "hsl(var(--muted-foreground))",
              cursor: "pointer", display: "flex", alignItems: "center", gap: "0.2rem",
            }}>
              <Plus style={{ width: "0.625rem", height: "0.625rem" }} /> Add
            </button>
          }
        >
          Tags
        </SectionLabel>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.375rem" }}>
          {tags.length === 0 ? (
            <span style={{ fontSize: "0.75rem", color: "hsl(var(--muted-foreground)/0.6)" }}>No tags</span>
          ) : tags.map((tag, i) => {
            const c = pickDepartmentColorForString(tag);
            return (
              <span key={i} style={{
                fontSize: "0.625rem", fontWeight: "600",
                padding: "0.15rem 0.5rem", borderRadius: "9999px",
                background: c.bg, color: c.text,
              }}>
                {tag}
              </span>
            );
          })}
        </div>

        {/* LINKED RECORD */}
        <SectionLabel>Linked {linkedType === "lead" ? "Lead" : "Resident"}</SectionLabel>
        {linkedRecord ? (
          <div style={{
            padding: "0.625rem 0.75rem", borderRadius: "0.5rem",
            background: "hsl(var(--muted)/0.4)", border: "1px solid hsl(var(--border))",
            display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "0.5rem",
          }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ margin: 0, fontSize: "0.8125rem", fontWeight: "600", color: "hsl(var(--foreground))" }}>
                {linkedRecord.first_name} {linkedRecord.last_name}
              </p>
              <span style={{
                display: "inline-block", marginTop: "0.25rem", fontSize: "0.625rem",
                padding: "0.1rem 0.4rem", borderRadius: "0.25rem",
                background: "hsl(var(--background))", color: "hsl(var(--muted-foreground))",
                textTransform: "capitalize",
              }}>
                {linkedType}{linkedRecord.status ? ` · ${linkedRecord.status.replace(/_/g, " ")}` : ""}
              </span>
            </div>
            <div style={{ display: "flex", gap: "0.25rem", flexShrink: 0 }}>
              <a
                href={linkedType === "resident" ? `/residents/${linkedRecord.id}` : `/leads/${linkedRecord.id}`}
                style={{ padding: "0.25rem", borderRadius: "0.25rem", color: "hsl(var(--muted-foreground))", textDecoration: "none" }}
                title="Open full record"
              >
                <ExternalLink style={{ width: "0.8125rem", height: "0.8125rem" }} />
              </a>
              <button
                onClick={() => {
                  if (linkedType === "resident") {
                    unlinkResidentMutation.mutate();
                  } else {
                    linkLeadMutation.mutate(null);
                  }
                }}
                disabled={linkedType === "resident" ? unlinkResidentMutation.isPending : linkLeadMutation.isPending}
                style={{ padding: "0.25rem", borderRadius: "0.25rem", color: "hsl(var(--muted-foreground))", background: "none", border: "none", cursor: "pointer" }}
              >
                <X style={{ width: "0.8125rem", height: "0.8125rem" }} />
              </button>
            </div>
          </div>
        ) : (
          <div>
            {!searchType ? (
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button onClick={() => setSearchType("resident")}
                  style={{ flex: 1, padding: "0.4rem", border: "1px dashed hsl(var(--border))", borderRadius: "0.3rem", background: "none", cursor: "pointer", fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))" }}>
                  + Resident
                </button>
                <button onClick={() => setSearchType("lead")}
                  style={{ flex: 1, padding: "0.4rem", border: "1px dashed hsl(var(--border))", borderRadius: "0.3rem", background: "none", cursor: "pointer", fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))" }}>
                  + Lead
                </button>
              </div>
            ) : (
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "0.3rem" }}>
                  <span style={{ fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))" }}>Search {searchType}s</span>
                  <button onClick={() => { setSearchType(null); setLinkSearch(""); setLinkResults([]); }}
                    style={{ background: "none", border: "none", cursor: "pointer", color: "hsl(var(--muted-foreground))" }}>
                    <X style={{ width: "0.7rem", height: "0.7rem" }} />
                  </button>
                </div>
                <input
                  autoFocus
                  value={linkSearch}
                  onChange={e => setLinkSearch(e.target.value)}
                  placeholder="Search by name…"
                  style={{
                    width: "100%", padding: "0.3rem 0.5rem", fontSize: "0.6875rem",
                    border: "1px solid hsl(var(--border))", borderRadius: "0.3rem",
                    background: "hsl(var(--background))", outline: "none", boxSizing: "border-box",
                    color: "hsl(var(--foreground))",
                  }}
                />
                {linkResults.length > 0 && (
                  <div style={{ marginTop: "0.25rem", border: "1px solid hsl(var(--border))", borderRadius: "0.3rem", overflow: "hidden" }}>
                    {linkResults.map(r => (
                      <button key={r.id}
                        onClick={() => {
                          if (searchType === "resident") {
                            // Persist via thread.resident_id. Local state is
                            // updated automatically by the linked-resident query
                            // re-running once the mutation invalidates.
                            linkResidentMutation.mutate(r.id);
                          } else {
                            linkLeadMutation.mutate(r.id);
                          }
                          setLinkSearch(""); setLinkResults([]); setSearchType(null);
                        }}
                        style={{
                          display: "block", width: "100%", textAlign: "left", padding: "0.4rem 0.5rem",
                          fontSize: "0.6875rem", borderBottom: "1px solid hsl(var(--border)/0.5)",
                          background: "none", border: "none", cursor: "pointer",
                          color: "hsl(var(--foreground))",
                        }}
                      >
                        {r.first_name} {r.last_name}
                        {r.status && <span style={{ marginLeft: "0.3rem", color: "hsl(var(--muted-foreground))" }}>· {r.status.replace(/_/g, " ")}</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* LINKED HOME */}
        <SectionLabel>Linked Home</SectionLabel>
        {thread?.facility_id ? (
          <div style={{
            padding: "0.5rem 0.75rem", borderRadius: "0.5rem",
            background: "hsl(var(--muted)/0.4)", border: "1px solid hsl(var(--border))",
            display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem",
          }}>
            <p style={{ margin: 0, flex: 1, minWidth: 0, fontSize: "0.8125rem", fontWeight: "600", color: "hsl(var(--foreground))" }}>
              {linkedHome ? homeLabel(linkedHome) : "Home"}
            </p>
            <a
              href={`/care-home?facility_id=${encodeURIComponent(thread.facility_id)}&tab=emails`}
              style={{ padding: "0.25rem", borderRadius: "0.25rem", color: "hsl(var(--muted-foreground))", textDecoration: "none" }}
              title="Open this home's emails"
            >
              <ExternalLink style={{ width: "0.8125rem", height: "0.8125rem" }} />
            </a>
            <button
              onClick={() => linkHomeMutation.mutate(null)}
              disabled={linkHomeMutation.isPending}
              title="Unlink home"
              style={{ padding: "0.25rem", borderRadius: "0.25rem", color: "hsl(var(--muted-foreground))", background: "none", border: "none", cursor: "pointer" }}
            >
              <X style={{ width: "0.8125rem", height: "0.8125rem" }} />
            </button>
          </div>
        ) : !homePicking ? (
          <button onClick={() => setHomePicking(true)}
            style={{ width: "100%", padding: "0.4rem", border: "1px dashed hsl(var(--border))", borderRadius: "0.3rem", background: "none", cursor: "pointer", fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))" }}>
            + Home
          </button>
        ) : (
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "0.3rem" }}>
              <span style={{ fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))" }}>Search homes</span>
              <button onClick={() => { setHomePicking(false); setHomeSearch(""); }}
                style={{ background: "none", border: "none", cursor: "pointer", color: "hsl(var(--muted-foreground))" }}>
                <X style={{ width: "0.7rem", height: "0.7rem" }} />
              </button>
            </div>
            <input
              autoFocus
              value={homeSearch}
              onChange={e => setHomeSearch(e.target.value)}
              placeholder="Home name or number…"
              style={{
                width: "100%", padding: "0.3rem 0.5rem", fontSize: "0.6875rem",
                border: "1px solid hsl(var(--border))", borderRadius: "0.3rem",
                background: "hsl(var(--background))", outline: "none", boxSizing: "border-box",
                color: "hsl(var(--foreground))",
              }}
            />
            {homeSearch.trim() && (
              <div style={{ marginTop: "0.25rem", border: "1px solid hsl(var(--border))", borderRadius: "0.3rem", overflow: "hidden", maxHeight: "10rem", overflowY: "auto" }}>
                {allFacilities
                  .filter(f => f.is_active !== false && homeLabel(f).toLowerCase().includes(homeSearch.trim().toLowerCase().replace(/^#/, "")))
                  .slice(0, 8)
                  .map(f => (
                    <button key={f.id}
                      onClick={() => { linkHomeMutation.mutate(String(f.id)); setHomePicking(false); setHomeSearch(""); }}
                      style={{
                        display: "block", width: "100%", textAlign: "left", padding: "0.4rem 0.5rem",
                        fontSize: "0.6875rem", borderBottom: "1px solid hsl(var(--border)/0.5)",
                        background: "none", border: "none", cursor: "pointer", color: "hsl(var(--foreground))",
                      }}
                    >
                      {homeLabel(f)}
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}

        {/* DND toggle */}
        <SectionLabel
          action={
            <button onClick={() => setShowDnd(v => !v)} style={{
              fontSize: "0.625rem", color: "hsl(var(--muted-foreground))",
              background: "none", border: "none", cursor: "pointer",
            }}>
              {showDnd ? "Hide" : "Manage"}
            </button>
          }
        >
          Do Not Disturb
        </SectionLabel>
        {showDnd && (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: "0.75rem", color: "hsl(var(--foreground))" }}>SMS</span>
              <Switch checked={dndSms} onCheckedChange={setDndSms} />
            </div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: "0.75rem", color: "hsl(var(--foreground))" }}>Email</span>
              <Switch checked={dndEmail} onCheckedChange={setDndEmail} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}