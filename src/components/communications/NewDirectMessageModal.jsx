import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Loader2, Search, User } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { useAuth, useReadOnlyMode } from "@/lib/AuthContext";
import { READ_ONLY_MESSAGE } from "@/components/ReadOnlyTooltip";
import { makeUserVisibility } from "@/lib/userVisibility";

export default function NewDirectMessageModal({ open, onClose, onThreadCreated, themeClass = "" }) {
  const { user } = useAuth();
  const isReadOnly = useReadOnlyMode();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [selectedUser, setSelectedUser] = useState(null);
  const [isGroup, setIsGroup] = useState(false);
  const [groupMembers, setGroupMembers] = useState([]);
  const [groupName, setGroupName] = useState("");

  const { data: allUsers = [], isLoading } = useQuery({
    queryKey: ["dm-picker-users"],
    queryFn: async () => {
      // Internal chat must work for every authenticated user, so we use
      // listInternalChatUsers (service-role, no role gate) instead of the
      // admin-only listAllUsers — the latter returns 403 for placement
      // agents and caregivers.
      const res = await base44.functions.invoke("listInternalChatUsers", {});
      const users = res?.data?.users || [];
      // Defensive: server already excludes the caller, but double-check.
      return users.filter(u => u.id !== user?.id);
    },
    staleTime: 60000,
    enabled: open,
  });

  // functional_assignment rows → case-insensitive role join. Used to hide system
  // users (app_manager / it_department) from the DM recipient list. Fails open:
  // if the table can't be read the map is empty and nobody is hidden.
  const { data: functionalAssignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: () => base44.entities.FunctionalAssignment.list().catch(() => []),
    staleTime: 5 * 60 * 1000,
    enabled: open,
  });
  const vis = useMemo(() => makeUserVisibility(functionalAssignments), [functionalAssignments]);

  // Never surface the app builder / IT as a chat recipient in operator UI.
  const visibleUsers = useMemo(() => vis.visibleUsers(allUsers), [vis, allUsers]);

  const filtered = useMemo(() => {
    if (!search.trim()) return visibleUsers;
    const q = search.toLowerCase();
    return visibleUsers.filter(u =>
      `${u.first_name || ""} ${u.last_name || ""}`.toLowerCase().includes(q) ||
      u.email?.toLowerCase().includes(q)
    );
  }, [visibleUsers, search]);

  const createMutation = useMutation({
    mutationFn: async () => {
      const myName = `${user?.first_name || ""} ${user?.last_name || ""}`.trim() || user?.email;
      const myId = user?.id;

      if (isGroup) {
        if (groupMembers.length < 1) throw new Error("Select at least one other member");
        const memberNames = groupMembers.map(m => `${m.first_name || ""} ${m.last_name || ""}`.trim() || m.email);
        const memberIds = groupMembers.map(m => m.id);
        const allIds = [myId, ...memberIds];
        const allNames = [myName, ...memberNames];
        const subject = groupName.trim() || allNames.join(", ");

        const thread = await base44.entities.CommunicationThread.create({
          inbox_type: "internal",
          department_key: "internal",
          source_channel: "internal",
          subject,
          status: "open",
          assigned_to: myId,
          notes: JSON.stringify({ participant_ids: allIds, participant_names: allNames, is_group: true }),
        });
        return thread;
      } else {
        if (!selectedUser) throw new Error("Select a user");
        const otherName = `${selectedUser.first_name || ""} ${selectedUser.last_name || ""}`.trim() || selectedUser.email;

        // Check if DM thread already exists between these two users.
        // Either side may have created the original thread, so we can't filter
        // by `assigned_to: myId` — that would only catch DMs I created and
        // produce duplicates whenever the other user opened the conversation.
        const allInternal = await base44.entities.CommunicationThread.filter({
          inbox_type: "internal",
          department_key: "internal",
        });
        const existingDM = allInternal.find(t => {
          try {
            const p = JSON.parse(t.notes || "{}");
            if (p.is_group) return false;
            const ids = p.participant_ids || [];
            return ids.includes(myId) && ids.includes(selectedUser.id);
          } catch { return false; }
        });
        if (existingDM) return existingDM;

        const thread = await base44.entities.CommunicationThread.create({
          inbox_type: "internal",
          department_key: "internal",
          source_channel: "internal",
          subject: otherName,
          status: "open",
          assigned_to: myId,
          notes: JSON.stringify({
            participant_ids: [myId, selectedUser.id],
            participant_names: [myName, otherName],
            is_group: false,
          }),
        });
        return thread;
      }
    },
    onSuccess: (thread) => {
      toast({ title: "Conversation started" });
      onThreadCreated(thread);
      onClose();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function toggleGroupMember(u) {
    setGroupMembers(prev =>
      prev.find(m => m.id === u.id) ? prev.filter(m => m.id !== u.id) : [...prev, u]
    );
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className={`${themeClass} max-w-md`}>
        <DialogHeader>
          <DialogTitle>New Direct Message</DialogTitle>
        </DialogHeader>

        {/* Group toggle */}
        <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
          <button
            onClick={() => setIsGroup(false)}
            style={{
              flex: 1, padding: "0.4rem", borderRadius: "0.375rem", fontSize: "0.8rem", fontWeight: "600",
              border: "1px solid hsl(var(--border))",
              background: !isGroup ? "hsl(var(--primary))" : "transparent",
              color: !isGroup ? "hsl(var(--primary-foreground))" : "hsl(var(--foreground))",
              cursor: "pointer",
            }}
          >
            Direct Message
          </button>
          <button
            onClick={() => setIsGroup(true)}
            style={{
              flex: 1, padding: "0.4rem", borderRadius: "0.375rem", fontSize: "0.8rem", fontWeight: "600",
              border: "1px solid hsl(var(--border))",
              background: isGroup ? "hsl(var(--primary))" : "transparent",
              color: isGroup ? "hsl(var(--primary-foreground))" : "hsl(var(--foreground))",
              cursor: "pointer",
            }}
          >
            Group Chat
          </button>
        </div>

        {isGroup && (
          <input
            value={groupName}
            onChange={e => setGroupName(e.target.value)}
            placeholder="Group name (optional)"
            style={{
              width: "100%", padding: "0.5rem 0.75rem", marginBottom: "0.5rem",
              fontSize: "0.875rem", border: "1px solid hsl(var(--border))", borderRadius: "0.375rem",
              background: "hsl(var(--background))", color: "hsl(var(--foreground))", outline: "none", boxSizing: "border-box",
            }}
          />
        )}

        {/* Search */}
        <div style={{ position: "relative", marginBottom: "0.5rem" }}>
          <Search style={{ position: "absolute", left: "0.625rem", top: "50%", transform: "translateY(-50%)", width: "0.875rem", height: "0.875rem", color: "hsl(var(--muted-foreground))" }} />
          <input
            autoFocus
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search people..."
            style={{
              width: "100%", paddingLeft: "2rem", paddingRight: "0.75rem", paddingTop: "0.5rem", paddingBottom: "0.5rem",
              fontSize: "0.8125rem", border: "1px solid hsl(var(--border))", borderRadius: "0.5rem",
              background: "hsl(var(--muted)/0.4)", color: "hsl(var(--foreground))", outline: "none", boxSizing: "border-box",
            }}
          />
        </div>

        {/* User list */}
        <div style={{ maxHeight: "260px", overflowY: "auto", border: "1px solid hsl(var(--border))", borderRadius: "0.5rem" }}>
          {isLoading ? (
            <div style={{ display: "flex", justifyContent: "center", padding: "1.5rem" }}>
              <Loader2 style={{ width: "1.25rem", height: "1.25rem", animation: "spin 0.8s linear infinite", color: "hsl(var(--primary))" }} />
            </div>
          ) : filtered.length === 0 ? (
            <p style={{ textAlign: "center", padding: "1.5rem", fontSize: "0.8125rem", color: "hsl(var(--muted-foreground))" }}>No users found</p>
          ) : filtered.map(u => {
            const name = `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email;
            const isSelected = isGroup
              ? groupMembers.some(m => m.id === u.id)
              : selectedUser?.id === u.id;

            return (
              <button
                key={u.id}
                onClick={() => isGroup ? toggleGroupMember(u) : setSelectedUser(u)}
                style={{
                  display: "flex", alignItems: "center", gap: "0.625rem",
                  width: "100%", padding: "0.625rem 0.75rem", textAlign: "left",
                  background: isSelected ? "hsl(var(--primary)/0.08)" : "transparent",
                  border: "none", borderBottom: "1px solid hsl(var(--border)/0.5)", cursor: "pointer",
                }}
                onMouseEnter={e => { if (!isSelected) e.currentTarget.style.background = "hsl(var(--muted)/0.5)"; }}
                onMouseLeave={e => { if (!isSelected) e.currentTarget.style.background = "transparent"; }}
              >
                <div style={{
                  width: "2rem", height: "2rem", borderRadius: "9999px",
                  background: isSelected ? "hsl(var(--primary))" : "hsl(var(--muted))",
                  display: "flex", alignItems: "center", justifyContent: "center",
                  fontSize: "0.75rem", fontWeight: "700",
                  color: isSelected ? "hsl(var(--primary-foreground))" : "hsl(var(--muted-foreground))",
                  flexShrink: 0,
                }}>
                  {name[0]?.toUpperCase() || <User style={{ width: "0.875rem", height: "0.875rem" }} />}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ fontSize: "0.875rem", fontWeight: "500", color: "hsl(var(--foreground))", margin: 0 }}>{name}</p>
                  <p style={{ fontSize: "0.7rem", color: "hsl(var(--muted-foreground))", margin: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{u.email}</p>
                </div>
                {isSelected && (
                  <span style={{ fontSize: "0.7rem", color: "hsl(var(--primary))", fontWeight: "700" }}>✓</span>
                )}
              </button>
            );
          })}
        </div>

        {isGroup && groupMembers.length > 0 && (
          <p style={{ fontSize: "0.75rem", color: "hsl(var(--muted-foreground))", marginTop: "0.25rem" }}>
            {groupMembers.length} member{groupMembers.length !== 1 ? "s" : ""} selected
          </p>
        )}

        <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem" }}>
          <Button variant="outline" onClick={onClose} style={{ flex: 1 }}>Cancel</Button>
          <Button
            onClick={() => { if (!isReadOnly) createMutation.mutate(); }}
            disabled={isReadOnly || createMutation.isPending || (!isGroup && !selectedUser) || (isGroup && groupMembers.length === 0)}
            title={isReadOnly ? READ_ONLY_MESSAGE : undefined}
            style={{ flex: 1 }}
          >
            {createMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null}
            {isGroup ? "Create Group" : "Start Chat"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}