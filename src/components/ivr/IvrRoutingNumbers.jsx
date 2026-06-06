import React, { useState, useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { Phone } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

// Validate E.164 format
const validateE164 = (number) => {
  if (!number) return true; // Optional field
  const e164Regex = /^\+[1-9]\d{1,14}$/;
  return e164Regex.test(number.replace(/\D/g, '').replace(/^1/, '+1'));
};

// Format phone number to E.164
const formatToE164 = (input) => {
  const cleaned = input.replace(/\D/g, '');
  if (!cleaned) return '';
  if (!cleaned.startsWith('1') && cleaned.length === 10) {
    return `+1${cleaned}`;
  }
  return `+${cleaned}`;
};

export default function IvrRoutingNumbers({ facility, onUpdate }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [numbers, setNumbers] = useState({
    home_number: facility.home_number || '',
    placement_number: facility.placement_number || '',
    admin_number: facility.admin_number || '',
  });
  const [config, setConfig] = useState({
    home_digit: facility.home_digit || '1',
    placement_digit: facility.placement_digit || '2',
    admin_digit: facility.admin_digit || '3',
    pre_action_for: facility.pre_action_for || 'all',
  });
  const [errors, setErrors] = useState({});

  const updateFacilityMutation = useMutation({
    mutationFn: async (data) => {
      return await base44.functions.invoke('updateFacilityFunction', {
        facilityId: facility.id,
        ...data,
      });
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['ivr-facilities'] });
      onUpdate(res.data.facility);
      setErrors({});
      toast({ title: 'Routing numbers updated' });
    },
    onError: (err) => {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    },
  });

  const handleNumberChange = (field, value) => {
    const formatted = formatToE164(value);
    setNumbers({ ...numbers, [field]: formatted });

    // Clear error when user starts typing valid format
    if (formatted && validateE164(formatted)) {
      setErrors({ ...errors, [field]: null });
    }
  };

  const handleSave = () => {
    const newErrors = {};

    Object.entries(numbers).forEach(([field, value]) => {
      if (value && !validateE164(value)) {
        newErrors[field] = 'Invalid E.164 format (e.g., +19165551234)';
      }
    });

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    const updateData = {};
    if (numbers.home_number !== facility.home_number) {
      updateData.home_number = numbers.home_number || null;
    }
    if (numbers.placement_number !== facility.placement_number) {
      updateData.placement_number = numbers.placement_number || null;
    }
    if (numbers.admin_number !== facility.admin_number) {
      updateData.admin_number = numbers.admin_number || null;
    }
    if (config.home_digit !== facility.home_digit) {
      updateData.home_digit = config.home_digit;
    }
    if (config.placement_digit !== facility.placement_digit) {
      updateData.placement_digit = config.placement_digit;
    }
    if (config.admin_digit !== facility.admin_digit) {
      updateData.admin_digit = config.admin_digit;
    }
    if (config.pre_action_for !== facility.pre_action_for) {
      updateData.pre_action_for = config.pre_action_for;
    }

    if (Object.keys(updateData).length === 0) {
      toast({ title: 'No changes to save' });
      return;
    }

    updateFacilityMutation.mutate(updateData);
  };

  const hasChanges = useMemo(() => {
    return (
      numbers.home_number !== (facility.home_number || '') ||
      numbers.placement_number !== (facility.placement_number || '') ||
      numbers.admin_number !== (facility.admin_number || '') ||
      config.home_digit !== (facility.home_digit || '1') ||
      config.placement_digit !== (facility.placement_digit || '2') ||
      config.admin_digit !== (facility.admin_digit || '3') ||
      config.pre_action_for !== (facility.pre_action_for || 'all')
    );
  }, [numbers, config, facility]);

  const NumberField = ({ label, field, placeholder }) => (
    <div className="space-y-1.5">
      <Label htmlFor={field} className="text-xs font-semibold">
        {label}
      </Label>
      <Input
        id={field}
        placeholder={placeholder}
        value={numbers[field]}
        onChange={(e) => handleNumberChange(field, e.target.value)}
        className={`text-xs h-8 ${errors[field] ? 'border-red-500' : ''}`}
      />
      {errors[field] && <p className="text-xs text-red-600">{errors[field]}</p>}
      <p className="text-xs text-muted-foreground">Format: +1 or (XXX) XXX-XXXX</p>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          <Phone className="w-4 h-4" />
          Routing Numbers
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {/* Routing Config */}
        <div className="bg-muted/40 p-3 rounded-lg space-y-3">
          <p className="text-xs font-semibold">Digit Mapping</p>
          
          <div className="space-y-2">
            <Label htmlFor="home-digit" className="text-xs">Press 1 for:</Label>
            <div className="flex items-center gap-2">
              <Select value={config.home_digit} onValueChange={(v) => setConfig({ ...config, home_digit: v })}>
                <SelectTrigger className="w-16 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">1</SelectItem>
                  <SelectItem value="2">2</SelectItem>
                  <SelectItem value="3">3</SelectItem>
                  <SelectItem value="4">4</SelectItem>
                  <SelectItem value="5">5</SelectItem>
                  <SelectItem value="6">6</SelectItem>
                  <SelectItem value="7">7</SelectItem>
                  <SelectItem value="8">8</SelectItem>
                  <SelectItem value="9">9</SelectItem>
                  <SelectItem value="0">0</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground flex-1">Care Home & Operations</p>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="placement-digit" className="text-xs">Press 2 for:</Label>
            <div className="flex items-center gap-2">
              <Select value={config.placement_digit} onValueChange={(v) => setConfig({ ...config, placement_digit: v })}>
                <SelectTrigger className="w-16 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">1</SelectItem>
                  <SelectItem value="2">2</SelectItem>
                  <SelectItem value="3">3</SelectItem>
                  <SelectItem value="4">4</SelectItem>
                  <SelectItem value="5">5</SelectItem>
                  <SelectItem value="6">6</SelectItem>
                  <SelectItem value="7">7</SelectItem>
                  <SelectItem value="8">8</SelectItem>
                  <SelectItem value="9">9</SelectItem>
                  <SelectItem value="0">0</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground flex-1">Placement Department</p>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="admin-digit" className="text-xs">Press 3 for:</Label>
            <div className="flex items-center gap-2">
              <Select value={config.admin_digit} onValueChange={(v) => setConfig({ ...config, admin_digit: v })}>
                <SelectTrigger className="w-16 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">1</SelectItem>
                  <SelectItem value="2">2</SelectItem>
                  <SelectItem value="3">3</SelectItem>
                  <SelectItem value="4">4</SelectItem>
                  <SelectItem value="5">5</SelectItem>
                  <SelectItem value="6">6</SelectItem>
                  <SelectItem value="7">7</SelectItem>
                  <SelectItem value="8">8</SelectItem>
                  <SelectItem value="9">9</SelectItem>
                  <SelectItem value="0">0</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground flex-1">Admin</p>
            </div>
          </div>

          <div className="border-t pt-3 space-y-2">
            <Label className="text-xs">Pre-Action Audio</Label>
            <Select value={config.pre_action_for} onValueChange={(v) => setConfig({ ...config, pre_action_for: v })}>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Play before all transfers</SelectItem>
                <SelectItem value="home">Play only for Care Home</SelectItem>
                <SelectItem value="placement">Play only for Placement</SelectItem>
                <SelectItem value="admin">Play only for Admin</SelectItem>
                <SelectItem value="none">Don't play pre-action audio</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="border-t pt-3" />

        {/* Phone Numbers */}
        <div className="space-y-3">
          <p className="text-xs font-semibold">Transfer Numbers</p>
          <NumberField
            label="Care Home & Operations"
            field="home_number"
            placeholder="+1 916 555 1111"
          />
          <NumberField
            label="Placement Department"
            field="placement_number"
            placeholder="+1 916 555 2222"
          />
          <NumberField
            label="Admin"
            field="admin_number"
            placeholder="+1 916 555 3333"
          />
        </div>

        <Button
          onClick={handleSave}
          disabled={!hasChanges || updateFacilityMutation.isPending}
          className="w-full h-8 text-xs"
        >
          {updateFacilityMutation.isPending ? 'Saving...' : 'Save Configuration'}
        </Button>
      </CardContent>
    </Card>
  );
}