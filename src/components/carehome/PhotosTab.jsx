import React, { useState, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { Camera, Plus, X, Trash2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import EmptyState from "@/components/EmptyState";

function LogActivityDialog({ careHome, residents, currentUser, onClose }) {
  const qc = useQueryClient();
  const fileRef = useRef();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [photos, setPhotos] = useState([]);
  const [involvedIds, setInvolvedIds] = useState([]);
  const [uploading, setUploading] = useState(false);

  function handleFiles(e) {
    const files = Array.from(e.target.files || []);
    setPhotos(p => [...p, ...files.map(f => ({ file: f, family_safe: true }))]);
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      setUploading(true);
      const uploaded = await Promise.all(photos.map(async p => {
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(p.file);
        });
        const res = await base44.functions.invoke('uploadCareHomeActivity', {
          care_home_id: careHome.id,
          filename: p.file.name,
          base64Data: base64,
        });
        return { url: res.data.file_url, filename: p.file.name, family_safe: p.family_safe, category: "Activity", uploaded_by: currentUser?.email, uploaded_at: new Date().toISOString() };
      }));
      setUploading(false);
      await base44.entities.Activity.create({
        care_home_id: careHome.id, title, description, activity_type: "social_hour",
        residents_involved: involvedIds, photos: uploaded,
        staff_facilitator: currentUser?.email,
        scheduled_datetime: new Date().toISOString(), actual_datetime: new Date().toISOString(), status: "published",
      });
    },
    onSuccess: () => { qc.invalidateQueries(["activities", careHome.id]); onClose(); },
  });

  const canSave = title && photos.length > 0;

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl">
        <DialogHeader><DialogTitle>Log Activity</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-6 py-2 max-h-[70vh] overflow-y-auto">
          <div className="space-y-4">
            <div>
              <Label className="text-xs mb-1 block">Activity Title *</Label>
              <Input value={title} onChange={e => setTitle(e.target.value)} className="h-8 text-sm" />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Description</Label>
              <textarea rows={3} className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" value={description} onChange={e => setDescription(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Photos</Label>
              <input ref={fileRef} type="file" multiple accept="image/*" className="hidden" onChange={handleFiles} />
              <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} className="mb-2">
                <Camera className="w-3.5 h-3.5 mr-1" /> Add Photos
              </Button>
              <div className="space-y-1">
                {photos.map((p, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs p-2 border rounded-md">
                    <span className="flex-1 truncate">{p.file.name}</span>
                    <span className="text-muted-foreground">Family-Safe</span>
                    <Switch checked={p.family_safe} onCheckedChange={v => setPhotos(prev => prev.map((ph, j) => j === i ? { ...ph, family_safe: v } : ph))} />
                    <button onClick={() => setPhotos(prev => prev.filter((_, j) => j !== i))}><X className="w-3.5 h-3.5 text-muted-foreground" /></button>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div>
            <Label className="text-xs mb-1 block">Residents Involved</Label>
            <Card className="max-h-60 overflow-y-auto">
              <CardContent className="p-3 space-y-2">
                {residents.map(r => (
                  <div key={r.id} className="flex items-center gap-2">
                    <Checkbox checked={involvedIds.includes(r.id)} onCheckedChange={v => setInvolvedIds(p => v ? [...p, r.id] : p.filter(id => id !== r.id))} id={`r-${r.id}`} />
                    <label htmlFor={`r-${r.id}`} className="text-sm cursor-pointer">{r.first_name} {r.last_name}</label>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!canSave || saveMutation.isPending || uploading} onClick={() => saveMutation.mutate()}>
            {uploading ? "Uploading..." : saveMutation.isPending ? "Saving..." : "Log Activity"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function PhotosTab({ careHome }) {
  const [activeCategory, setActiveCategory] = useState("Activities");
  const [logOpen, setLogOpen] = useState(false);

  const { data: activities = [] } = useQuery({
    queryKey: ["activities", careHome?.id],
    queryFn: () => base44.entities.Activity.filter({ care_home_id: careHome.id }, "-scheduled_datetime"),
    enabled: !!careHome?.id,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });
  const { data: currentUser } = useQuery({ queryKey: ["me"], queryFn: () => base44.auth.me() });

  const allPhotos = activities.flatMap(a =>
    (a.photos || []).map(p => ({ ...p, activityTitle: a.title, activityDate: a.actual_datetime }))
  );
  const activityPhotos = allPhotos.filter(p => p.category === "Activity" || !p.category);

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div className="flex gap-1">
          {["Activities","Meal Photos","Housekeeping"].map(c => (
            <button key={c} onClick={() => setActiveCategory(c)}
              className={`px-3 py-1.5 text-xs rounded-md font-medium transition-colors ${activeCategory === c ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-accent"}`}>
              {c}
            </button>
          ))}
        </div>
        <Button size="sm" onClick={() => setLogOpen(true)}><Plus className="w-3.5 h-3.5 mr-1" />Log Activity</Button>
      </div>

      {activeCategory === "Activities" ? (
        activityPhotos.length === 0 ? (
          <EmptyState icon={Camera} title="No photos yet" description="Log an activity with photos to see them here." />
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
            {activityPhotos.map((p, i) => (
              <div key={i} className="group relative rounded-lg overflow-hidden border border-border">
                <img src={p.url} alt={p.activityTitle} className="w-full h-32 object-cover" />
                <div className="p-2">
                  <p className="text-xs font-medium truncate">{p.activityTitle}</p>
                  <p className="text-xs text-muted-foreground">{p.activityDate ? format(new Date(p.activityDate), "MMM d, yyyy") : "—"}</p>
                </div>
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="p-8 text-center text-sm text-muted-foreground border border-dashed border-border rounded-lg">
          {activeCategory} section coming soon.
        </div>
      )}

      {logOpen && <LogActivityDialog careHome={careHome} residents={residents} currentUser={currentUser} onClose={() => setLogOpen(false)} />}
    </div>
  );
}