import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, MessageSquare, Stethoscope, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { BLOCK_OUTSIDE_CLOSE, useDiscardGuard } from "@/components/common/DiscardGuard";
import { format } from "date-fns";

import { usePersonLabel } from "@/hooks/usePersonLabel";
const TYPE_CONFIG = {
  care:          { label: "Care",          color: "bg-blue-50 text-blue-700 border-blue-200",   icon: Stethoscope },
  communication: { label: "Communication", color: "bg-purple-50 text-purple-700 border-purple-200", icon: MessageSquare },
  internal:      { label: "Internal",      color: "bg-gray-100 text-gray-600 border-gray-200",  icon: Lock },
};

export default function CareNotesTab({ residentId }) {
  const who = usePersonLabel();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [addOpen, setAddOpen] = useState(false);
  const [filterType, setFilterType] = useState("all");
  const [form, setForm] = useState({ note_type: "care", note_text: "", created_by: "" });
  // A stray tap outside the box must not throw away a typed note: only X or Cancel closes it, asking first if text was typed.
  const noteGuard = useDiscardGuard({ dirty: !!form.note_text.trim(), onDiscard: () => setAddOpen(false) });

  const { data: notes = [], isLoading } = useQuery({
    queryKey: ["care-notes", residentId],
    queryFn: () => base44.entities.CareNote.filter({ resident_id: residentId }, "-created_date"),
    enabled: !!residentId,
  });

  const addMutation = useMutation({
    mutationFn: () => base44.entities.CareNote.create({
      resident_id: residentId,
      note_type: form.note_type,
      note_text: form.note_text,
      ...(form.created_by ? { created_by: form.created_by } : {}),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["care-notes", residentId] });
      setForm({ note_type: "care", note_text: "", created_by: "" });
      setAddOpen(false);
      toast({ title: "Note added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const filtered = filterType === "all" ? notes : notes.filter(n => n.note_type === filterType);

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex items-center gap-2 flex-wrap">
        <Select value={filterType} onValueChange={setFilterType}>
          <SelectTrigger className="w-40 h-8 text-xs">
            <SelectValue placeholder="Filter by type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Types</SelectItem>
            <SelectItem value="care">Care</SelectItem>
            <SelectItem value="communication">Communication</SelectItem>
            <SelectItem value="internal">Internal</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" className="ml-auto" onClick={() => setAddOpen(true)}>
          <Plus className="w-3.5 h-3.5 mr-1.5" />Add Note
        </Button>
      </div>

      {/* Notes list */}
      {isLoading ? (
        <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-10 text-muted-foreground text-sm">No notes found.</div>
      ) : (
        <div className="space-y-2">
          {filtered.map(note => {
            const cfg = TYPE_CONFIG[note.note_type] || TYPE_CONFIG.care;
            const Icon = cfg.icon;
            return (
              <div key={note.id} className="border border-border rounded-lg p-4 bg-card">
                <div className="flex items-start gap-3">
                  <div className={`mt-0.5 p-1.5 rounded-md border ${cfg.color}`}>
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <Badge variant="outline" className={`text-xs ${cfg.color}`}>{cfg.label}</Badge>
                      <span className="text-xs text-muted-foreground">
                        {note.created_date ? format(new Date(note.created_date), "MMM d, yyyy h:mm a") : "—"}
                      </span>
                      {note.created_by && (
                        <span className="text-xs text-muted-foreground">· {who(note.created_by)}</span>
                      )}
                    </div>
                    <p className="text-sm text-foreground whitespace-pre-wrap">{note.note_text}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add Note Dialog */}
      <Dialog open={addOpen} onOpenChange={(v) => { if (!v) noteGuard.requestClose(); else setAddOpen(v); }}>
        <DialogContent className="max-w-md" {...BLOCK_OUTSIDE_CLOSE}>
          <DialogHeader><DialogTitle>Add Care Note</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Type</Label>
              <Select value={form.note_type} onValueChange={v => setForm({ ...form, note_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="care">Care</SelectItem>
                  <SelectItem value="communication">Communication</SelectItem>
                  <SelectItem value="internal">Internal</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Note *</Label>
              <textarea
                className="w-full min-h-[120px] mt-1 rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                placeholder="Enter note..."
                value={form.note_text}
                onChange={e => setForm({ ...form, note_text: e.target.value })}
              />
            </div>
            <div>
              <Label>Author (optional)</Label>
              <input
                className="flex h-9 w-full mt-1 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                placeholder="Your name"
                value={form.created_by}
                onChange={e => setForm({ ...form, created_by: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={noteGuard.requestClose}>Cancel</Button>
            <Button onClick={() => addMutation.mutate()} disabled={!form.note_text.trim() || addMutation.isPending}>
              {addMutation.isPending ? "Saving..." : "Save Note"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {noteGuard.prompt}
    </div>
  );
}