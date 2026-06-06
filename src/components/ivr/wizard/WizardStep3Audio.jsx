import React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Music, Upload, Play } from 'lucide-react';

export default function WizardStep3Audio({ formData, setFormData }) {
  const handleAudioFileUpload = async (e, field) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // In production, upload to S3/CDN and get URL
    // For now, we'll just show a placeholder
    const audioUrl = URL.createObjectURL(file);
    setFormData({ ...formData, [field]: audioUrl });
  };

  const AudioField = ({ label, field, description, icon: Icon }) => (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Icon className="w-4 h-4 text-primary" />
        <Label className="text-sm font-semibold">{label}</Label>
      </div>
      <p className="text-xs text-muted-foreground">{description}</p>

      {formData[field] ? (
        <div className="space-y-2">
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg">
            <p className="text-xs text-emerald-900">
              ✓ Audio file selected
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => new Audio(formData[field]).play()}
              className="h-8 text-xs gap-1"
            >
              <Play className="w-3 h-3" />
              Preview
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setFormData({ ...formData, [field]: '' })}
              className="h-8 text-xs"
            >
              Remove
            </Button>
          </div>
        </div>
      ) : (
        <label className="flex items-center justify-center w-full p-4 border-2 border-dashed border-border rounded-lg cursor-pointer hover:bg-muted/50 transition-colors">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Upload className="w-4 h-4" />
            <span>Click to upload audio</span>
          </div>
          <input
            type="file"
            accept="audio/*"
            onChange={(e) => handleAudioFileUpload(e, field)}
            className="hidden"
          />
        </label>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
        <p className="text-xs text-blue-900">
          <strong>Audio Files:</strong> Upload pre-recorded audio files for your IVR system. Both fields are optional.
        </p>
      </div>

      <AudioField
        label="Welcome Audio"
        field="welcome_audio_url"
        description="Played when the call is answered. E.g., 'Welcome to [Facility Name]...'"
        icon={Music}
      />

      <AudioField
        label="Invalid Option Audio"
        field="invalid_option_audio_url"
        description="Played when the caller presses an invalid digit. E.g., 'Invalid option. Please try again.'"
        icon={Music}
      />

      <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg">
        <p className="text-xs text-amber-900 space-y-1">
          <p><strong>Best practices:</strong></p>
          <ul className="list-disc list-inside space-y-0.5">
            <li>Use MP3 or WAV format</li>
            <li>Keep welcome audio under 30 seconds</li>
            <li>Use clear, professional audio quality</li>
            <li>You can upload audio files later in the facility settings</li>
          </ul>
        </p>
      </div>
    </div>
  );
}