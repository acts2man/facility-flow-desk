import React, { useState, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { Upload, Loader, Play } from 'lucide-react';

const VALID_DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '#'];
const ACTION_TYPES = [
  { value: 'dial', label: 'Dial / Transfer' },
  { value: 'hangup', label: 'Hang Up' },
  { value: 'submenu', label: 'Submenu' },
];

export default function AddIvrOptionModal({ facilityId, onClose, onSuccess }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    digit: '',
    label: '',
    action_type: 'dial',
    target_number: '',
    audio_url: '',
  });
  const [errors, setErrors] = useState({});
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef(null);

  const handleAudioUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const reader = new FileReader();
      reader.onload = async () => {
        const base64 = reader.result.split(',')[1];
        const res = await base44.functions.invoke('uploadIvrAudio', {
          facilityId,
          field: 'option_audio',
          fileData: base64,
          fileName: file.name,
        });
        setForm((f) => ({ ...f, audio_url: res.data.url }));
        toast({ title: 'Audio uploaded' });
        setUploading(false);
      };
      reader.onerror = () => {
        toast({ title: 'Upload failed', variant: 'destructive' });
        setUploading(false);
      };
      reader.readAsDataURL(file);
    } catch (err) {
      toast({ title: 'Upload failed', description: err.message, variant: 'destructive' });
      setUploading(false);
    }
  };

  const createOptionMutation = useMutation({
    mutationFn: async (data) => {
      return await base44.functions.invoke('createIvrOptionFunction', data);
    },
    onSuccess: () => {
      toast({ title: 'IVR option created' });
      onSuccess();
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const validateForm = () => {
    const newErrors = {};

    if (!form.digit) {
      newErrors.digit = 'Digit is required';
    } else if (!VALID_DIGITS.includes(form.digit)) {
      newErrors.digit = 'Invalid digit (0-9, *, #)';
    }

    if (!form.label.trim()) {
      newErrors.label = 'Label is required';
    }

    if (form.action_type === 'dial' && !form.target_number.trim()) {
      newErrors.target_number = 'Target number is required for dial action';
    }

    if (form.target_number) {
      const e164Regex = /^\+[1-9]\d{1,14}$/;
      const cleaned = form.target_number.replace(/\D/g, '');
      if (cleaned && !e164Regex.test(`+${cleaned}`) && !e164Regex.test(`+1${cleaned}`)) {
        newErrors.target_number = 'Invalid phone number format (e.g., +19165551234)';
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = () => {
    if (!validateForm()) return;

    createOptionMutation.mutate({
      facility_id: facilityId,
      digit: form.digit,
      label: form.label,
      action_type: form.action_type,
      target_number: form.target_number || null,
      audio_url: form.audio_url || null,
    });
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-sm">Add IVR Option</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Digit */}
          <div className="space-y-1.5">
            <Label htmlFor="digit" className="text-xs font-semibold">
              Digit *
            </Label>
            <Select value={form.digit} onValueChange={(v) => setForm({ ...form, digit: v })}>
              <SelectTrigger id="digit" className="text-xs h-8">
                <SelectValue placeholder="Select digit" />
              </SelectTrigger>
              <SelectContent>
                {VALID_DIGITS.map((d) => (
                  <SelectItem key={d} value={d}>
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.digit && <p className="text-xs text-red-600">{errors.digit}</p>}
          </div>

          {/* Label */}
          <div className="space-y-1.5">
            <Label htmlFor="label" className="text-xs font-semibold">
              Label *
            </Label>
            <Input
              id="label"
              placeholder="e.g., Placement Department"
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
              className="text-xs h-8"
            />
            {errors.label && <p className="text-xs text-red-600">{errors.label}</p>}
          </div>

          {/* Action Type */}
          <div className="space-y-1.5">
            <Label htmlFor="action" className="text-xs font-semibold">
              Action Type
            </Label>
            <Select value={form.action_type} onValueChange={(v) => setForm({ ...form, action_type: v })}>
              <SelectTrigger id="action" className="text-xs h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ACTION_TYPES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Target Number */}
          {form.action_type === 'dial' && (
            <div className="space-y-1.5">
              <Label htmlFor="target" className="text-xs font-semibold">
                Target Number *
              </Label>
              <Input
                id="target"
                placeholder="+1 916 555 1234"
                value={form.target_number}
                onChange={(e) => setForm({ ...form, target_number: e.target.value })}
                className="text-xs h-8"
              />
              {errors.target_number && <p className="text-xs text-red-600">{errors.target_number}</p>}
            </div>
          )}

          {/* Audio — pre-action message */}
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">
              Pre-Action Audio <span className="font-normal text-muted-foreground">(Optional)</span>
            </Label>
            <p className="text-xs text-muted-foreground">
              {form.action_type === 'dial'
                ? 'Plays before transferring — e.g. "This call will be recorded..."'
                : 'Plays before the action fires'}
            </p>
            <div className="flex gap-2">
              <Input
                placeholder="https://... or upload →"
                value={form.audio_url}
                onChange={(e) => setForm({ ...form, audio_url: e.target.value })}
                className="text-xs h-8 flex-1"
              />
              {form.audio_url && (
                <Button size="sm" variant="outline" className="h-8 w-8 p-0 shrink-0"
                  onClick={() => new Audio(form.audio_url).play()} title="Preview">
                  <Play className="w-3 h-3" />
                </Button>
              )}
              <input ref={fileInputRef} type="file" accept="audio/*" className="hidden" onChange={handleAudioUpload} />
              <Button size="sm" variant="outline" className="h-8 gap-1 text-xs shrink-0"
                onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                {uploading ? <Loader className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                {uploading ? 'Uploading...' : 'Upload'}
              </Button>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={createOptionMutation.isPending}>
            {createOptionMutation.isPending ? 'Creating...' : 'Create Option'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}