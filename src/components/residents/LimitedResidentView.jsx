import React, { useMemo, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ShieldAlert, StickyNote } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useFacilityAccess } from "@/lib/facilityAccess";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import ResidentNotesTab from "@/components/notes/ResidentNotesTab";
import MARTab from "@/components/care/MARTab";
import AssessmentsTab from "@/components/care/AssessmentsTab";
import ResidentAlertsTab from "@/components/residents/ResidentAlertsTab";
import ResidentTasksTab from "@/components/residents/ResidentTasksTab";
import ResidentContactsSection from "@/components/residents/ResidentContactsSection";
import TransportationTab from "@/components/residents/TransportationTab";
import {
  limitedResidentAccess, limitedTabOrDefault, residentHomeId, LIMITED_DENIED_TEXT,
} from "@/lib/limitedResidentView";

const TAB_LABELS = {
  notes: "Notes", mar: "MAR", assessments: "Assessments", alerts: "Alerts",
  tasks: "Tasks", contacts: "Contacts", transportation: "PCP & Transportation",
};

// Care-home seats see this INSTEAD of the full resident profile (see src/lib/limitedResidentView.js).
// It reads no billing profile, invoice, income, insurance or document, and offers no Edit / Transfer / Discharge / Hold / Delete.
export default function LimitedResidentView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualFunctionalRole, actualUser } = useAuth();
  const { allowedFacilityIds, isReady } = useFacilityAccess();
  const [activeTab, setActiveTab] = useState("notes");
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState("");

  const { data: resident, isLoading } = useQuery({
    queryKey: ["residents", "by-id", id, "limited"],
    queryFn: () => base44.entities.Resident.filter({ id }).then(r => r[0]),
    enabled: !!id,
    staleTime: 30000,
  });
  const { data: assignments = [], isLoading: loadingAssign } = useQuery({
    queryKey: ["resident-assignments", id],
    queryFn: () => base44.entities.Assignment.filter({ resident_id: id }),
    enabled: !!id,
    staleTime: 30000,
  });
  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => base44.entities.Bed.list(), staleTime: 60000 });
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => base44.entities.Room.list(), staleTime: 60000 });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list(), staleTime: 60000 });

  const bedMap = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])), [beds]);
  const roomMap = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])), [rooms]);
  const homeId = useMemo(() => residentHomeId(assignments, bedMap, roomMap), [assignments, bedMap, roomMap]);
  const home = facilities.find(f => f.id === homeId);

  const noteMutation = useMutation({
    // Care notes ONLY (owner decision). The type is fixed here, not chosen on screen.
    mutationFn: () => base44.entities.ResidentNote.create({
      resident_id: id, note_type: "care", body: noteText,
      author_user_id: actualUser?.id, author_role: actualFunctionalRole || null,
      pinned: false, attachments: [], thread: [],
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-notes", id] });
      setNoteText(""); setNoteOpen(false); setActiveTab("notes");
      toast({ title: "Care note added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (isLoading || loadingAssign || !isReady) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!resident) return <div className="p-6 text-sm text-muted-foreground">Resident not found.</div>;

  const access = limitedResidentAccess({ functionalRole: actualFunctionalRole, resident, homeId, allowedFacilityIds });
  if (!access.ok) {
    return (
      <div className="max-w-md mx-auto mt-24 text-center space-y-3">
        <ShieldAlert className="w-10 h-10 mx-auto text-muted-foreground" />
        <h2 className="text-lg font-semibold">Not available</h2>
        <p className="text-sm text-muted-foreground">{LIMITED_DENIED_TEXT[access.reason]}</p>
        <Button variant="outline" size="sm" onClick={() => navigate(-1)}>Go back</Button>
      </div>
    );
  }

  const activeAssignment = assignments.find(a => a.status === "active");
  const room = roomMap[bedMap[activeAssignment?.bed_id]?.room_id];
  const name = `${resident.first_name} ${resident.last_name}`;
  const tab = limitedTabOrDefault(activeTab);

  return (
    <div>
      <button onClick={() => navigate(-1)} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4">
        <ArrowLeft className="w-4 h-4" /> Back
      </button>
      <div className="flex flex-wrap items-center gap-3 mb-5">
        <div>
          <h1 className="text-xl font-semibold">{name}</h1>
          <p className="text-sm text-muted-foreground">
            {[home?.name?.replace(/^#\d+\s*/, ""), room ? `Room ${room.room_number || room.name || ""}`.trim() : null].filter(Boolean).join(" · ")}
          </p>
        </div>
        <Badge variant="outline" className="capitalize">{resident.status}</Badge>
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => setNoteOpen(true)}>
          <StickyNote className="w-3.5 h-3.5 mr-1.5" />Add Care Note
        </Button>
      </div>

      <Tabs value={tab} onValueChange={setActiveTab} className="mb-4">
        <TabsList className="mb-4 flex-wrap h-auto">
          {Object.entries(TAB_LABELS).map(([v, label]) => <TabsTrigger key={v} value={v}>{label}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="notes"><ResidentNotesTab residentId={id} focusNoteId={null} /></TabsContent>
        <TabsContent value="mar"><MARTab residentId={id} /></TabsContent>
        <TabsContent value="assessments"><AssessmentsTab residentId={id} /></TabsContent>
        <TabsContent value="alerts"><ResidentAlertsTab residentId={id} residentName={name} /></TabsContent>
        <TabsContent value="tasks"><ResidentTasksTab residentId={id} /></TabsContent>
        <TabsContent value="contacts"><ResidentContactsSection residentId={id} /></TabsContent>
        <TabsContent value="transportation"><TransportationTab residentId={id} resident={resident} /></TabsContent>
      </Tabs>

      <Dialog open={noteOpen} onOpenChange={(v) => { setNoteOpen(v); if (!v) setNoteText(""); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add Care Note</DialogTitle></DialogHeader>
          <div>
            <Label>Note *</Label>
            <Textarea value={noteText} onChange={e => setNoteText(e.target.value)} placeholder="Enter note..." className="min-h-[100px] mt-1" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoteOpen(false)}>Cancel</Button>
            <Button onClick={() => noteMutation.mutate()} disabled={!noteText.trim() || noteMutation.isPending}>
              {noteMutation.isPending ? "Saving..." : "Save Note"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
