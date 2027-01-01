import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Download, Paperclip, Search, Users, X } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { chatGroupUpdate, chatSearch, chatFileUrl, parseChatNotes, CHAT_EDIT_WINDOW_NOTE } from "@/lib/chatV1";

const personName = (u) => `${u?.first_name || ""} ${u?.last_name || ""}`.trim() || u?.email || "";

/** Everyone who can be chatted with (same list as New Message). */
export function useChatPeople(enabled) {
  return useQuery({
    queryKey: ["dm-picker-users"],
    queryFn: async () => (await base44.functions.invoke("listInternalChatUsers", {}))?.data?.users || [],
    staleTime: 60000,
    enabled,
  });
}

/** Files on one message: click to open through a 60-second signed link. */
export function ChatFiles({ files }) {
  if (!files?.length) return null;
  const open = async (f) => {
    try { window.open(await chatFileUrl(f.storage_path), "_blank", "noopener"); } catch { window.alert("Could not open this file."); }
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem", marginTop: "0.3rem" }}>
      {files.map((f) => (
        <button key={f.id} onClick={() => open(f)} className="text-left text-xs underline inline-flex items-center gap-1" style={{ background: "none", border: "none", cursor: "pointer", color: "inherit" }}>
          <Download className="w-3 h-3" /> {f.filename}
        </button>
      ))}
    </div>
  );
}

/** Edit / delete of my own message, with the record-keeping note. */
export function ChatOwnActions({ onEdit, onDelete }) {
  return (
    <span className="opacity-0 group-hover:opacity-100" style={{ fontSize: "0.6875rem", display: "inline-flex", gap: "0.5rem" }} title={CHAT_EDIT_WINDOW_NOTE}>
      <button onClick={onEdit} style={{ background: "none", border: "none", cursor: "pointer", color: "hsl(var(--muted-foreground))", padding: 0 }}>Edit</button>
      <button onClick={onDelete} style={{ background: "none", border: "none", cursor: "pointer", color: "hsl(var(--muted-foreground))", padding: 0 }}>Delete</button>
    </span>
  );
}

/** Pending attachments chips under the composer. */
export function PendingFiles({ files, onRemove }) {
  if (!files.length) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem", marginBottom: "0.35rem" }}>
      {files.map((f, i) => (
        <span key={i} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-muted">
          <Paperclip className="w-3 h-3" /> {f.name}
          <button onClick={() => onRemove(i)} aria-label="Remove file" style={{ background: "none", border: "none", cursor: "pointer", padding: 0 }}><X className="w-3 h-3" /></button>
        </span>
      ))}
    </div>
  );
}

/** Suggestions while typing "@". */
export function MentionList({ matches, onPick }) {
  if (!matches.length) return null;
  return (
    <div className="border border-border rounded-md bg-card shadow-sm" style={{ marginBottom: "0.35rem" }}>
      {matches.map((m) => (
        <button key={m.id} onClick={() => onPick(m)} className="block w-full text-left text-xs px-2 py-1 hover:bg-muted" style={{ background: "none", border: "none", cursor: "pointer" }}>
          @{m.name}
        </button>
      ))}
    </div>
  );
}

/** Rename, add people, remove people. Everyone in the group may; every change is kept on record. */
export function ChatGroupDialog({ thread, open, onClose, onDone }) {
  const qc = useQueryClient();
  const { data: people = [] } = useChatPeople(open);
  const notes = parseChatNotes(thread);
  const [name, setName] = useState(thread?.subject || "");
  const [add, setAdd] = useState([]);
  const [remove, setRemove] = useState([]);
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const inGroup = new Set(notes.ids);
  const candidates = people.filter((u) => !inGroup.has(u.id) && personName(u).toLowerCase().includes(q.toLowerCase())).slice(0, 8);
  const toggle = (list, setList, id) => setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const save = useMutation({
    mutationFn: () => chatGroupUpdate(thread.id, name.trim() === (thread.subject || "") ? null : name.trim(), add, remove),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["comm-threads-internal"] });
      onDone?.();
      onClose();
    },
    onError: (e) => setErr(e?.message || "Could not save."),
  });
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Group chat</DialogTitle></DialogHeader>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Group name" maxLength={80} />
        <div className="text-xs font-semibold mt-2">People in this group</div>
        {notes.ids.map((id, i) => (
          <label key={id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!remove.includes(id)} onChange={() => toggle(remove, setRemove, id)} />
            {notes.names[i] || id}
          </label>
        ))}
        <div className="text-xs font-semibold mt-2">Add people</div>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" />
        {candidates.map((u) => (
          <label key={u.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={add.includes(u.id)} onChange={() => toggle(add, setAdd, u.id)} />
            {personName(u)}
          </label>
        ))}
        {err && <div className="text-xs text-red-600">{err}</div>}
        <div className="text-[11px] text-muted-foreground">Changes to a group are kept on record.</div>
        <Button onClick={() => save.mutate()} disabled={save.isPending}>Save</Button>
      </DialogContent>
    </Dialog>
  );
}

export function GroupButton({ onClick }) {
  return (
    <button onClick={onClick} title="Group settings" className="p-1.5 rounded hover:bg-muted" style={{ background: "none", border: "none", cursor: "pointer" }}>
      <Users className="w-4 h-4" />
    </button>
  );
}

/** Search across my chats; a result opens its chat. */
export function ChatSearchBox({ onOpenThread }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const { data: rows = [] } = useQuery({
    queryKey: ["chat-search", q],
    queryFn: () => chatSearch(q),
    enabled: open && q.trim().length >= 2,
    staleTime: 10000,
  });
  return (
    <div style={{ position: "relative" }}>
      <button onClick={() => setOpen((v) => !v)} title="Search chats" className="p-1.5 rounded hover:bg-muted" style={{ background: "none", border: "none", cursor: "pointer" }}>
        <Search className="w-4 h-4" />
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-1 w-80 border border-border rounded-md bg-card shadow-md p-2">
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your chats" />
          <div style={{ maxHeight: "16rem", overflowY: "auto" }}>
            {rows.map((r) => (
              <button
                key={r.message_id}
                onClick={() => { if (onOpenThread) onOpenThread(r.thread_id); setOpen(false); }}
                className="block w-full text-left text-xs py-1.5 px-1 hover:bg-muted"
                style={{ background: "none", border: "none", cursor: "pointer" }}
              >
                <div className="font-semibold">{r.from_name}</div>
                <div className="text-muted-foreground">{r.snippet}</div>
              </button>
            ))}
            {q.trim().length >= 2 && rows.length === 0 && <div className="text-xs text-muted-foreground p-1">No matches.</div>}
          </div>
        </div>
      )}
    </div>
  );
}
