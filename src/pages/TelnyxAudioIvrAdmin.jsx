import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/use-toast';
import PageHeader from '@/components/PageHeader';
import { Music, Edit2, Play } from 'lucide-react';

export default function TelnyxAudioIvrAdmin() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedFacility, setSelectedFacility] = useState(null);
  const [editingAudio, setEditingAudio] = useState(null);
  const [audioForm, setAudioForm] = useState({ url: '' });

  const { data: facilities = [], isLoading } = useQuery({
    queryKey: ['facilities-ivr'],
    queryFn: () => base44.entities.Facility.list(),
  });

  const updateFacilityMutation = useMutation({
    mutationFn: ({ id, data }) => base44.entities.Facility.update(id, data),
    onSuccess: (_, variables) => {
      qc.invalidateQueries({ queryKey: ['facilities-ivr'] });
      setSelectedFacility(prev => ({ ...prev, ...variables.data }));
      toast({ title: 'Audio URL updated' });
      setEditingAudio(null);
      setAudioForm({ url: '' });
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const handleSaveAudio = () => {
    const url = audioForm.url.trim();
    if (!url) {
      toast({ title: 'Error', description: 'Audio URL is required', variant: 'destructive' });
      return;
    }

    if (editingAudio.type === 'welcome') {
      updateFacilityMutation.mutate({ id: selectedFacility.id, data: { welcome_audio_url: url } });
    } else if (editingAudio.type === 'preaction') {
      updateFacilityMutation.mutate({ id: selectedFacility.id, data: { pre_action_audio_url: url } });
    } else if (editingAudio.type === 'invalid') {
      updateFacilityMutation.mutate({ id: selectedFacility.id, data: { invalid_option_audio_url: url } });
    }
  };

  const playAudio = (audioUrl) => {
    if (!audioUrl) return;
    const audio = new Audio(audioUrl);
    audio.play().catch((err) => toast({ title: 'Playback error', description: err.message, variant: 'destructive' }));
  };

  const activeFacilities = facilities.filter(f => f.telnyx_number);

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="IVR Audio Management" description="Manage welcome audio for IVR-enabled facilities (hosted in Supabase)" />

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Facility List */}
        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle className="text-sm">Facilities with IVR</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {activeFacilities.length === 0 && (
              <p className="text-xs text-muted-foreground">No facilities with a Telnyx number configured.</p>
            )}
            {activeFacilities.map((f) => (
              <button
                key={f.id}
                onClick={() => setSelectedFacility(f)}
                className={`w-full text-left p-2 rounded text-xs transition-colors ${
                  selectedFacility?.id === f.id ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'
                }`}
              >
                <div className="font-medium truncate">{f.name}</div>
                <div className="opacity-70 truncate">{f.telnyx_number}</div>
              </button>
            ))}
          </CardContent>
        </Card>

        {/* Audio Config */}
        {selectedFacility && (
          <Card className="lg:col-span-3">
            <CardHeader>
              <CardTitle className="text-sm">
                <Music className="w-4 h-4 inline mr-2" />
                {selectedFacility.name} — Audio Configuration
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              {/* Welcome Audio */}
              <AudioRow
                label="Welcome Audio"
                description="Played when the call is answered"
                url={selectedFacility.welcome_audio_url}
                onEdit={() => {
                  setEditingAudio({ type: 'welcome' });
                  setAudioForm({ url: selectedFacility.welcome_audio_url || '' });
                }}
                onPlay={() => playAudio(selectedFacility.welcome_audio_url)}
              />

              {/* Pre-Action Audio */}
              <AudioRow
                label="Pre-Action Audio"
                description="Plays before transferring (e.g., 'This call will be recorded')"
                url={selectedFacility.pre_action_audio_url}
                onEdit={() => {
                  setEditingAudio({ type: 'preaction' });
                  setAudioForm({ url: selectedFacility.pre_action_audio_url || '' });
                }}
                onPlay={() => playAudio(selectedFacility.pre_action_audio_url)}
              />

              {/* Invalid Option Audio */}
              <AudioRow
                label="Invalid Option Audio"
                description="Played when an unrecognized digit is pressed"
                url={selectedFacility.invalid_option_audio_url}
                onEdit={() => {
                  setEditingAudio({ type: 'invalid' });
                  setAudioForm({ url: selectedFacility.invalid_option_audio_url || '' });
                }}
                onPlay={() => playAudio(selectedFacility.invalid_option_audio_url)}
              />

              {/* IVR Options */}

            </CardContent>
          </Card>
        )}
      </div>

      {/* Edit Audio Dialog */}
      <Dialog open={!!editingAudio} onOpenChange={(open) => { if (!open) { setEditingAudio(null); setAudioForm({ url: '' }); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-sm">
              {editingAudio?.type === 'welcome' ? 'Edit Welcome Audio' :
               editingAudio?.type === 'preaction' ? 'Edit Pre-Action Audio' :
               editingAudio?.type === 'invalid' ? 'Edit Invalid Option Audio' :
               'Edit Audio'}
            </DialogTitle>
          </DialogHeader>
          <div>
            <Label className="text-xs">Supabase Audio URL</Label>
            <Input
              placeholder="https://your-project.supabase.co/storage/v1/object/public/ivr-audio/welcome.mp3"
              value={audioForm.url}
              onChange={(e) => setAudioForm({ url: e.target.value })}
              className="text-xs mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Upload the audio file to Supabase Storage (ivr-audio bucket) and paste the public URL here.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => { setEditingAudio(null); setAudioForm({ url: '' }); }}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleSaveAudio}
              disabled={updateFacilityMutation.isPending}
            >
              {updateFacilityMutation.isPending ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AudioRow({ label, description, url, onEdit, onPlay }) {
  return (
    <div className="border rounded-lg p-4 space-y-2">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-semibold">{label}</p>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        <Button size="sm" variant="outline" onClick={onEdit} className="h-7 text-xs">
          <Edit2 className="w-3 h-3 mr-1" />Edit
        </Button>
      </div>
      {url ? (
        <div className="flex items-center gap-2">
          <Input readOnly value={url} className="text-xs h-7 bg-muted" />
          <Button size="sm" variant="outline" onClick={onPlay} className="h-7 w-7 p-0 shrink-0">
            <Play className="w-3 h-3" />
          </Button>
        </div>
      ) : (
        <Badge variant="outline" className="text-xs">Not configured</Badge>
      )}
    </div>
  );
}