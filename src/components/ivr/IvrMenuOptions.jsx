import React, { useState, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/use-toast';
import { ListOrdered, Plus, Play, Edit2, Trash2, Upload, Loader, Check, X } from 'lucide-react';
import AddIvrOptionModal from './AddIvrOptionModal';

export default function IvrMenuOptions({ facility }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editAudioUrl, setEditAudioUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef({});

  const updateOptionMutation = useMutation({
    mutationFn: async ({ optionId, audio_url }) => {
      return await base44.functions.invoke('updateIvrOptionFunction', { optionId, audio_url });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivrOptions', facility.id] });
      setEditingId(null);
      toast({ title: 'Audio updated' });
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const handleAudioUpload = async (e, optionId) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const reader = new FileReader();
      reader.onload = async () => {
        const base64 = reader.result.split(',')[1];
        const res = await base44.functions.invoke('uploadIvrAudio', {
          facilityId: facility.id,
          field: 'option_audio',
          fileData: base64,
          fileName: file.name,
        });
        setEditAudioUrl(res.data.url);
        toast({ title: 'Audio uploaded — click Save to confirm' });
        setUploading(false);
      };
      reader.onerror = () => { toast({ title: 'Upload failed', variant: 'destructive' }); setUploading(false); };
      reader.readAsDataURL(file);
    } catch (err) {
      toast({ title: 'Upload failed', description: err.message, variant: 'destructive' });
      setUploading(false);
    }
  };

  const { data: options = [], isLoading } = useQuery({
    queryKey: ['ivrOptions', facility.id],
    queryFn: async () => {
      const res = await base44.functions.invoke('getFacilityIvrOptionsFunction', {
        facilityId: facility.id,
        isActive: false,
      });
      return (res.data.options || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    },
    enabled: !!facility?.id,
  });

  const deleteOptionMutation = useMutation({
    mutationFn: async (optionId) => {
      return await base44.functions.invoke('deleteIvrOptionFunction', { optionId });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivrOptions', facility.id] });
      toast({ title: 'IVR option deleted' });
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const actionTypeLabels = {
    dial: 'Dial/Transfer',
    transfer: 'Transfer',
    hangup: 'Hang Up',
    submenu: 'Submenu',
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-2">
            <ListOrdered className="w-4 h-4" />
            IVR Menu Options ({options.length})
          </CardTitle>
          <Button
            size="sm"
            onClick={() => setShowAddModal(true)}
            className="h-7 text-xs gap-1"
          >
            <Plus className="w-3 h-3" />
            Add Option
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-6">
            <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : options.length === 0 ? (
          <div className="text-center py-6">
            <p className="text-xs text-muted-foreground mb-3">No IVR options configured yet</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowAddModal(true)}
              className="h-7 text-xs gap-1"
            >
              <Plus className="w-3 h-3" />
              Add First Option
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            {options.map((option) => (
              <div
                key={option.id}
                className="flex items-start justify-between p-3 bg-muted/50 rounded-lg border border-border hover:border-primary/50 transition-colors"
              >
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant="outline" className="font-mono text-xs bg-primary/10 text-primary border-primary/30">
                      {option.digit}
                    </Badge>
                    <p className="text-xs font-semibold text-foreground">{option.label}</p>
                    <Badge variant="outline" className="text-xs">
                      {actionTypeLabels[option.action_type] || option.action_type}
                    </Badge>
                  </div>

                  {option.target_number && (
                    <p className="text-xs text-muted-foreground font-mono">
                      → {option.target_number}
                    </p>
                  )}

                  {/* Audio row / edit panel */}
                  {editingId === option.id ? (
                    <div className="flex gap-2 items-center mt-1">
                      <Input
                        value={editAudioUrl}
                        onChange={(e) => setEditAudioUrl(e.target.value)}
                        placeholder="https://... or upload →"
                        className="text-xs h-7 flex-1"
                        autoFocus
                      />
                      {editAudioUrl && (
                        <Button size="sm" variant="outline" className="h-7 w-7 p-0"
                          onClick={() => new Audio(editAudioUrl).play()} title="Preview">
                          <Play className="w-3 h-3" />
                        </Button>
                      )}
                      <input
                        ref={(el) => { fileInputRef.current[option.id] = el; }}
                        type="file" accept="audio/*" className="hidden"
                        onChange={(e) => handleAudioUpload(e, option.id)}
                      />
                      <Button size="sm" variant="outline" className="h-7 gap-1 text-xs"
                        onClick={() => fileInputRef.current[option.id]?.click()} disabled={uploading}>
                        {uploading ? <Loader className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                      </Button>
                      <Button size="sm" className="h-7 w-7 p-0"
                        onClick={() => updateOptionMutation.mutate({ optionId: option.id, audio_url: editAudioUrl })}
                        disabled={updateOptionMutation.isPending}>
                        <Check className="w-3 h-3" />
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7 w-7 p-0"
                        onClick={() => setEditingId(null)}>
                        <X className="w-3 h-3" />
                      </Button>
                    </div>
                  ) : option.audio_url ? (
                    <div className="flex items-center gap-2">
                      <p className="text-xs text-muted-foreground truncate max-w-xs">
                        🔊 {option.audio_url.length > 40 ? option.audio_url.substring(0, 40) + '...' : option.audio_url}
                      </p>
                      <Button size="sm" variant="ghost" onClick={() => new Audio(option.audio_url).play()} className="h-5 w-5 p-0">
                        <Play className="w-2.5 h-2.5" />
                      </Button>
                    </div>
                  ) : (
                    <Button
                      size="sm" variant="outline"
                      className="h-6 text-xs gap-1 text-muted-foreground border-dashed"
                      onClick={() => { setEditingId(option.id); setEditAudioUrl(''); }}
                    >
                      <Upload className="w-3 h-3" />
                      Add pre-transfer audio
                    </Button>
                  )}
                </div>

                <div className="flex gap-1 shrink-0 ml-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                    title="Edit audio"
                    onClick={() => { setEditingId(option.id); setEditAudioUrl(option.audio_url || ''); }}
                  >
                    <Edit2 className="w-3 h-3" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-destructive/60 hover:text-destructive"
                    onClick={() => deleteOptionMutation.mutate(option.id)}
                    disabled={deleteOptionMutation.isPending}
                    title="Delete option"
                  >
                    <Trash2 className="w-3 h-3" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      {showAddModal && (
        <AddIvrOptionModal
          facilityId={facility.id}
          onClose={() => setShowAddModal(false)}
          onSuccess={() => {
            setShowAddModal(false);
            qc.invalidateQueries({ queryKey: ['ivrOptions', facility.id] });
          }}
        />
      )}
    </Card>
  );
}