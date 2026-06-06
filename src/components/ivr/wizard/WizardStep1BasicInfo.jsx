import React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export default function WizardStep1BasicInfo({ formData, setFormData, errors }) {
  const handleTelnyxChange = (value) => {
    // Just store the value as typed, validation happens on submission
    setFormData({ ...formData, telnyx_number: value });
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="name" className="text-sm font-semibold">
          Facility Name *
        </Label>
        <Input
          id="name"
          placeholder="e.g., Downtown Care Home"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          className={`h-9 ${errors.name ? 'border-red-500' : ''}`}
        />
        {errors.name && <p className="text-xs text-red-600">{errors.name}</p>}
        <p className="text-xs text-muted-foreground">
          Enter a unique name for this facility
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="telnyx" className="text-sm font-semibold">
          Telnyx Number (Incoming) *
        </Label>
        <Input
          id="telnyx"
          placeholder="+1 916 555 1234"
          value={formData.telnyx_number}
          onChange={(e) => handleTelnyxChange(e.target.value)}
          className={`h-9 font-mono ${errors.telnyx_number ? 'border-red-500' : ''}`}
        />
        {errors.telnyx_number && <p className="text-xs text-red-600">{errors.telnyx_number}</p>}
        <p className="text-xs text-muted-foreground">
          The Telnyx number that receives incoming calls. Must be unique. Format: +1XXXXXXXXXX
        </p>
      </div>

      <div className="mt-6 p-4 bg-blue-50 border border-blue-200 rounded-lg">
        <p className="text-xs text-blue-900">
          <strong>Note:</strong> This Telnyx number will be the main entry point for your facility's IVR system.
        </p>
      </div>
    </div>
  );
}