import React, { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';

const ACTION_TYPES = [
  { value: 'dial', label: 'Dial / Transfer' },
  { value: 'hangup', label: 'Hang Up' },
  { value: 'submenu', label: 'Submenu' },
];

export default function IvrFlowNodeEditor({ option, onClose, onSave, isSaving }) {
  const [form, setForm] = useState({
    digit: option.digit,
    label: option.label,
    action_type: option.action_type,
    target_number: option.target_number || '',
    audio_url: option.audio_url || '',
  });
  const [errors, setErrors] = useState({});

  const validateForm = () => {
    const newErrors = {};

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
        newErrors.target_number = 'Invalid phone number format';
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSave = () => {
    if (!validateForm()) return;

    onSave({
      id: option.id,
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
          <DialogTitle className="flex items-center gap-2">
            <Badge variant="outline" className="font-mono bg-primary/10 text-primary border-primary/30">
              {option.digit}
            </Badge>
            Edit Menu Option
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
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
                className="text-xs h-8 font-mono"
              />
              {errors.target_number && <p className="text-xs text-red-600">{errors.target_number}</p>}
            </div>
          )}

          {/* Audio URL */}
          <div className="space-y-1.5">
            <Label htmlFor="audio" className="text-xs font-semibold">
              Audio URL (Optional)
            </Label>
            <Input
              id="audio"
              placeholder="https://..."
              value={form.audio_url}
              onChange={(e) => setForm({ ...form, audio_url: e.target.value })}
              className="text-xs h-8"
            />
            <p className="text-xs text-muted-foreground">Audio prompt for this menu option</p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={isSaving}>
            {isSaving ? 'Saving...' : 'Save Changes'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}