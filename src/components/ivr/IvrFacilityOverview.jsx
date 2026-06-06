import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/use-toast';
import { Building2, Check, X } from 'lucide-react';

export default function IvrFacilityOverview({ facility, onUpdate }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState(facility.name);
  const [editTelnyx, setEditTelnyx] = useState(facility.telnyx_number);
  const [telnyxError, setTelnyxError] = useState('');

  const updateFacilityMutation = useMutation({
    mutationFn: async (data) => {
      return await base44.functions.invoke('updateFacilityFunction', { facilityId: facility.id, ...data });
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['ivr-facilities'] });
      onUpdate(res.data.facility);
      setIsEditing(false);
      toast({ title: 'Facility updated' });
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const toggleActiveMutation = useMutation({
    mutationFn: async () => {
      return await base44.functions.invoke('updateFacilityFunction', {
        facilityId: facility.id,
        is_active: !facility.is_active,
      });
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['ivr-facilities'] });
      onUpdate(res.data.facility);
      toast({ title: facility.is_active ? 'Facility deactivated' : 'Facility activated' });
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const handleSaveName = () => {
    if (!editName.trim()) {
      toast({ title: 'Error', description: 'Name cannot be empty', variant: 'destructive' });
      return;
    }
    if (editName === facility.name) {
      setIsEditing(false);
      return;
    }
    updateFacilityMutation.mutate({ name: editName });
  };

  const handleSaveTelnyx = () => {
    if (!editTelnyx.trim()) {
      setTelnyxError('Telnyx number is required');
      return;
    }
    const e164Regex = /^\+[1-9]\d{1,14}$/;
    const cleaned = editTelnyx.replace(/\D/g, '');
    if (!e164Regex.test(`+${cleaned}`) && !e164Regex.test(`+1${cleaned}`)) {
      setTelnyxError('Invalid E.164 format (e.g., +19165551234)');
      return;
    }
    if (editTelnyx === facility.telnyx_number) {
      setEditTelnyx(facility.telnyx_number);
      return;
    }
    updateFacilityMutation.mutate({ telnyx_number: editTelnyx });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4" />
            Facility Overview
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Name */}
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Facility Name</Label>
          {isEditing ? (
            <div className="flex gap-2">
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="text-xs h-8"
                autoFocus
              />
              <Button
                size="sm"
                variant="default"
                onClick={handleSaveName}
                disabled={updateFacilityMutation.isPending}
                className="h-8 w-8 p-0 shrink-0"
              >
                <Check className="w-3 h-3" />
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditName(facility.name);
                  setIsEditing(false);
                }}
                className="h-8 w-8 p-0 shrink-0"
              >
                <X className="w-3 h-3" />
              </Button>
            </div>
          ) : (
            <div className="flex items-center justify-between p-2.5 bg-muted/50 rounded-lg border border-border">
              <p className="text-sm font-medium">{facility.name}</p>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setIsEditing(true)}
                className="h-6 text-xs"
              >
                Edit
              </Button>
            </div>
          )}
        </div>

        {/* Telnyx Number */}
         <div className="space-y-1.5">
           <Label className="text-xs font-semibold">Telnyx Number</Label>
           <div className="flex gap-2">
             <Input
               value={editTelnyx}
               onChange={(e) => {
                 setEditTelnyx(e.target.value);
                 setTelnyxError('');
               }}
               placeholder="+1 916 555 1234"
               className={`text-xs h-8 ${telnyxError ? 'border-red-500' : ''}`}
             />
             <Button
               size="sm"
               variant="default"
               onClick={handleSaveTelnyx}
               disabled={updateFacilityMutation.isPending}
               className="h-8 px-3 text-xs"
             >
               Save
             </Button>
           </div>
           {telnyxError && <p className="text-xs text-red-600">{telnyxError}</p>}
           <p className="text-xs text-muted-foreground">Format: +1 or (XXX) XXX-XXXX</p>
         </div>

        {/* Active Toggle */}
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Status</Label>
          <div className="flex items-center justify-between p-2.5 bg-muted/50 rounded-lg border border-border">
            <Badge
              variant={facility.is_active ? 'default' : 'secondary'}
              className="text-xs"
            >
              {facility.is_active ? 'Active' : 'Inactive'}
            </Badge>
            <Button
              size="sm"
              variant="outline"
              onClick={() => toggleActiveMutation.mutate()}
              disabled={toggleActiveMutation.isPending}
              className="h-6 text-xs"
            >
              {toggleActiveMutation.isPending ? 'Updating...' : 'Toggle'}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}