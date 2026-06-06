import React, { useState, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { supabase } from '@/lib/supabaseClient';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { Music, Play, Upload, Copy, Loader } from 'lucide-react';

export default function IvrAudioConfiguration({ facility }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editingField, setEditingField] = useState(null);
  const [audioUrls, setAudioUrls] = useState({
    welcome: facility.welcome_audio_url || '',
    preaction: facility.pre_action_audio_url || '',
    invalid: facility.invalid_option_audio_url || '',
  });
  const [uploading, setUploading] = useState(false);
  const [initializeError, setInitializeError] = useState(null);
  const fileInputRef = useRef({});

  // Setup storage on mount
  React.useEffect(() => {
    base44.functions.invoke('setupAndTestStorage', {}).catch(() => {});
  }, []);

  // Sync state when facility changes
  React.useEffect(() => {
    setAudioUrls({
      welcome: facility.welcome_audio_url || '',
      preaction: facility.pre_action_audio_url || '',
      invalid: facility.invalid_option_audio_url || '',
    });
  }, [facility]);

  const updateAudioMutation = useMutation({
    mutationFn: async (data) => {
      return await base44.functions.invoke('updateFacilityFunction', {
        facilityId: facility.id,
        ...data,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivr-facilities'] });
      setEditingField(null);
      toast({ title: 'Audio URL saved' });
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const handleFileUpload = async (e, field) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    try {
      // Convert file to base64 for transmission
      const reader = new FileReader();
      reader.onload = async () => {
        const base64 = reader.result.split(',')[1];
        const res = await base44.functions.invoke('uploadIvrAudio', {
          facilityId: facility.id,
          field,
          fileData: base64,
          fileName: file.name
        });

        setAudioUrls(prev => ({ ...prev, [field]: res.data.url }));
        setEditingField(field);
        toast({ title: 'File uploaded', description: 'Click Save to confirm' });
        setUploading(false);
      };
      reader.onerror = () => {
        toast({ title: 'Upload failed', description: 'Could not read file', variant: 'destructive' });
        setUploading(false);
      };
      reader.readAsDataURL(file);
    } catch (err) {
      toast({ title: 'Upload failed', description: err.message, variant: 'destructive' });
      setUploading(false);
    }
  };

  const handleSaveAudio = () => {
    const currentUrl = audioUrls[editingField];
    if (!currentUrl.trim()) {
      toast({ title: 'Error', description: 'URL is required', variant: 'destructive' });
      return;
    }

    const data = {};
    if (editingField === 'welcome') {
      data.welcome_audio_url = currentUrl;
    } else if (editingField === 'preaction') {
      data.pre_action_audio_url = currentUrl;
    } else if (editingField === 'invalid') {
      data.invalid_option_audio_url = currentUrl;
    }

    updateAudioMutation.mutate(data);
  };

  const AudioField = ({ label, value, field, description }) => (
    <div className="space-y-1.5">
      <Label className="text-xs font-semibold">{label}</Label>
      <p className="text-xs text-muted-foreground">{description}</p>
      {editingField === field ? (
        <div className="space-y-2">
          <Input
            value={audioUrls[field]}
            onChange={(e) => setAudioUrls(prev => ({ ...prev, [field]: e.target.value }))}
            placeholder="https://..."
            className="text-xs h-8"
            autoFocus
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              className="h-7 text-xs flex-1"
              onClick={handleSaveAudio}
              disabled={updateAudioMutation.isPending}
            >
              {updateAudioMutation.isPending ? 'Saving...' : 'Save URL'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setEditingField(null);
                setAudioUrls(prev => ({ ...prev, [field]: value }));
              }}
              className="h-7 text-xs"
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          {value ? (
            <>
              <Input
                readOnly
                value={value}
                className="text-xs h-8 bg-muted/50 flex-1"
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => new Audio(value).play()}
                className="h-8 w-8 p-0 shrink-0"
                title="Play audio"
              >
                <Play className="w-3 h-3" />
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(value);
                  toast({ title: 'URL copied' });
                }}
                className="h-8 w-8 p-0 shrink-0"
                title="Copy URL"
              >
                <Copy className="w-3 h-3" />
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditingField(field);
                }}
                className="h-8 w-8 p-0 shrink-0"
                title="Edit URL"
              >
                ✎
              </Button>
            </>
          ) : (
            <>
              <div className="flex-1 p-2 bg-muted/30 rounded border border-border">
                <p className="text-xs text-muted-foreground italic">Not configured</p>
              </div>
              <label className="cursor-pointer">
                <input
                  ref={(el) => { fileInputRef.current[field] = el; }}
                  type="file"
                  accept="audio/*"
                  onChange={(e) => handleFileUpload(e, field)}
                  disabled={uploading}
                  className="hidden"
                />
                <Button
                  size="sm"
                  className="h-8 text-xs gap-1"
                  onClick={() => fileInputRef.current[field]?.click()}
                  disabled={uploading}
                >
                  {uploading ? (
                    <>
                      <Loader className="w-3 h-3 animate-spin" />
                      Uploading...
                    </>
                  ) : (
                    <>
                      <Upload className="w-3 h-3" />
                      Upload
                    </>
                  )}
                </Button>
              </label>
            </>
          )}
        </div>
      )}
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          <Music className="w-4 h-4" />
          Audio Configuration
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <AudioField
          label="Welcome Audio"
          value={facility.welcome_audio_url}
          field="welcome"
          description="Played when call is answered"
        />

        <div className="border-t pt-3" />

        <AudioField
          label="Pre-Action Audio"
          value={facility.pre_action_audio_url}
          field="preaction"
          description="Played before transferring (e.g., 'This call will be recorded')"
        />

        <div className="border-t pt-3" />

        <AudioField
          label="Invalid Option Audio"
          value={facility.invalid_option_audio_url}
          field="invalid"
          description="Played when invalid DTMF is received"
        />

        <div className="mt-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
          <p className="text-xs text-blue-900">
            <strong>Tip:</strong> Upload audio files directly or paste HTTPS URLs (S3, CloudFront, Bunny CDN, etc.)
          </p>
        </div>
      </CardContent>
    </Card>
  );
}