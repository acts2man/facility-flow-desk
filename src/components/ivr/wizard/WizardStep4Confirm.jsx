import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Building2, Phone, Music, Check } from 'lucide-react';

export default function WizardStep4Confirm({ formData }) {
  return (
    <div className="space-y-4">
      <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg flex items-start gap-3">
        <Check className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
        <div>
          <p className="text-sm font-semibold text-emerald-900">Ready to create facility</p>
          <p className="text-xs text-emerald-800 mt-1">
            Review the details below. You can edit these settings anytime.
          </p>
        </div>
      </div>

      {/* Basic Info */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            <Building2 className="w-4 h-4" />
            Basic Information
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-xs text-muted-foreground font-semibold">Facility Name</p>
              <p className="text-sm font-medium mt-1">{formData.name}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground font-semibold">Telnyx Number</p>
              <p className="text-sm font-mono font-medium mt-1">{formData.telnyx_number}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Routing Numbers */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            <Phone className="w-4 h-4" />
            Routing Configuration
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {[
            { digit: '1', label: 'Placement', field: 'placement_number' },
            { digit: '2', label: 'Care Home', field: 'home_number' },
            { digit: '3', label: 'Administration', field: 'admin_number' },
          ].map((item) => (
            <div key={item.digit} className="flex items-center justify-between p-2 bg-muted/50 rounded">
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="font-mono bg-primary/10 text-primary border-primary/30">
                  {item.digit}
                </Badge>
                <span className="text-xs font-medium">{item.label}</span>
              </div>
              <p className="text-xs font-mono text-foreground">
                {formData[item.field] || '—'}
              </p>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Audio Configuration */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            <Music className="w-4 h-4" />
            Audio Files
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="flex items-center justify-between p-2 bg-muted/50 rounded">
            <span className="text-xs font-medium">Welcome Audio</span>
            <Badge variant="outline" className="text-xs">
              {formData.welcome_audio_url ? '✓ Configured' : 'Not set'}
            </Badge>
          </div>
          <div className="flex items-center justify-between p-2 bg-muted/50 rounded">
            <span className="text-xs font-medium">Invalid Option Audio</span>
            <Badge variant="outline" className="text-xs">
              {formData.invalid_option_audio_url ? '✓ Configured' : 'Not set'}
            </Badge>
          </div>
        </CardContent>
      </Card>

      {/* Auto-seeding info */}
      <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
        <p className="text-xs text-blue-900 space-y-2">
          <p><strong>What happens next:</strong></p>
          <ul className="list-disc list-inside space-y-1">
            <li>Your facility will be created in the system</li>
            <li>Three IVR menu options will be automatically created (digits 1, 2, 3)</li>
            <li>Each option will route to the corresponding department number</li>
            <li>You can edit all settings anytime from the facility details page</li>
          </ul>
        </p>
      </div>
    </div>
  );
}