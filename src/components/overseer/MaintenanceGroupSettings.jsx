import React, { useCallback, useEffect, useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  listMembers, addMember, setPrimary, removeMember, listPickableUsers,
} from "@/lib/overseerMaintenanceApi";
import {
  pickerCandidates, removeGuard, setPrimaryGuard, sortMembers,
} from "@/lib/overseerMaintenanceLogic";

function Confirm({ title, text, confirmLabel, busy, onCancel, onConfirm }) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onCancel(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{text}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button onClick={onConfirm} disabled={busy}>{busy ? "Saving..." : confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function MaintenanceGroupSettings({ canEdit = false }) {
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(null); // { kind: 'primary'|'remove', member }
  const [busy, setBusy] = useState(false);
  const [users, setUsers] = useState(null);
  const [search, setSearch] = useState("");
  const [showPicker, setShowPicker] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await listMembers();
    if (res.ok) { setMembers(sortMembers(res.members)); setError(""); }
    else { setMembers([]); setError(res.error); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function openPicker() {
    setShowPicker(true);
    if (users === null) {
      const res = await listPickableUsers(base44);
      if (res.ok) setUsers(res.users); else { setUsers([]); setMessage(res.error); }
    }
  }

  const candidates = useMemo(() => pickerCandidates(users || [], members, search).slice(0, 12), [users, members, search]);

  async function run(fn, id) {
    setBusy(true);
    setMessage("");
    const res = await fn(id);
    setBusy(false);
    setConfirm(null);
    if (!res.ok) setMessage(res.error);
    await load();
  }

  function askPrimary(m) {
    const g = setPrimaryGuard(members, m.user_id);
    if (!g.ok) { setMessage(g.error); return; }
    setConfirm({ kind: "primary", member: m });
  }
  function askRemove(m) {
    const g = removeGuard(members, m.user_id);
    if (!g.ok) { setMessage(g.error); return; }
    setConfirm({ kind: "remove", member: m });
  }

  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold">Maintenance group</h3>
      <p className="text-sm text-muted-foreground">
        Repairs are assigned to the Primary automatically. Other members can take them over. If the Primary has not
        marked I'm on it within 24 hours the other members and the home director are alerted.
      </p>
      {message && <p className="text-sm text-red-600" role="alert">{message}</p>}
      {loading && <p className="text-sm text-muted-foreground">Loading...</p>}
      {!loading && error && <p className="text-sm text-muted-foreground">{error}</p>}
      {!loading && !error && members.length === 0 && (
        <p className="text-sm text-muted-foreground">Nobody is in the Maintenance group yet.</p>
      )}
      <ul className="space-y-2">
        {members.map((m) => (
          <li key={m.user_id} className="rounded-lg border p-3 flex items-center justify-between gap-2 flex-wrap">
            <div>
              <div className="font-medium flex items-center gap-2">
                {m.name || m.email}
                {m.is_primary && <Badge>Primary</Badge>}
                {m.active === false && <Badge variant="outline">Inactive</Badge>}
              </div>
              <div className="text-xs text-muted-foreground">{m.email}</div>
            </div>
            {canEdit && (
              <div className="flex gap-2">
                {!m.is_primary && (
                  <Button size="sm" variant="outline" onClick={() => askPrimary(m)}>Make primary</Button>
                )}
                <Button size="sm" variant="outline" onClick={() => askRemove(m)}>Remove</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <div className="space-y-2">
          {!showPicker ? (
            <Button size="sm" onClick={openPicker}>Add a member</Button>
          ) : (
            <div className="rounded-lg border p-3 space-y-2">
              <Input placeholder="Search by name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
              {users === null && <p className="text-sm text-muted-foreground">Loading people...</p>}
              {users !== null && candidates.length === 0 && (
                <p className="text-sm text-muted-foreground">No matching active logins.</p>
              )}
              <ul className="space-y-1">
                {candidates.map((u) => (
                  <li key={u.id} className="flex items-center justify-between gap-2">
                    <span className="text-sm">{u.name} <span className="text-xs text-muted-foreground">{u.email}</span></span>
                    <Button size="sm" variant="outline" disabled={busy}
                      onClick={() => run(addMember, u.id)}>Add</Button>
                  </li>
                ))}
              </ul>
              <Button size="sm" variant="ghost" onClick={() => { setShowPicker(false); setSearch(""); }}>Done</Button>
            </div>
          )}
        </div>
      )}
      {confirm?.kind === "primary" && (
        <Confirm
          title="Make this person the Primary?"
          text={`${confirm.member.name || confirm.member.email} will receive new repairs automatically. The current Primary stays a member.`}
          confirmLabel="Make primary" busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => run(setPrimary, confirm.member.user_id)}
        />
      )}
      {confirm?.kind === "remove" && (
        <Confirm
          title="Remove from the Maintenance group?"
          text={`${confirm.member.name || confirm.member.email} will no longer be able to act on repairs.`}
          confirmLabel="Remove" busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => run(removeMember, confirm.member.user_id)}
        />
      )}
    </section>
  );
}
