import React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';

export default function WizardStep2Routing({ formData, setFormData, errors }) {
  const handleNumberChange = (field, value) => {
    setFormData({ ...formData, [field]: value });
  };

  const RoutingField = ({ label, field, digit, description }) => (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Badge variant="outline" className="font-mono bg-primary/10 text-primary border-primary/30">
          {digit}
        </Badge>
        <Label htmlFor={field} className="text-sm font-semibold">
          {label}
        </Label>
      </div>
      <Input
        id={field}
        placeholder="+1 916 555 1234"
        value={formData[field]}
        onChange={(e) => handleNumberChange(field, e.target.value)}
        className={`h-9 font-mono ${errors[field] ? 'border-red-500' : ''}`}
      />
      {errors[field] && <p className="text-xs text-red-600">{errors[field]}</p>}
      <p className="text-xs text-muted-foreground">{description}</p>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
        <p className="text-xs text-blue-900">
          <strong>Routing Numbers:</strong> Set up the departments where incoming calls will be transferred. All fields are optional but recommended.
        </p>
      </div>

      <RoutingField
        label="Care Home & Operations"
        field="home_number"
        digit="1"
        description="Callers press 1 to reach the care home and operations"
      />

      <RoutingField
        label="Placement Department"
        field="placement_number"
        digit="2"
        description="Callers press 2 to reach the placement department"
      />

      <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg">
        <p className="text-xs text-amber-900">
          <strong>Tip:</strong> You can update these numbers anytime in the facility settings. They'll automatically create corresponding IVR menu options.
        </p>
      </div>
    </div>
  );
}