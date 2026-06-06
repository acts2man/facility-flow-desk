import React, { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/use-toast';
import { Phone, AlertCircle, CheckCircle, Loader } from 'lucide-react';

export default function IvrTestCall() {
  const { toast } = useToast();
  const [testNumber, setTestNumber] = useState('');
  const [selectedFacilityId, setSelectedFacilityId] = useState('');

  const { data: facilitiesRes, isLoading: facilitiesLoading } = useQuery({
    queryKey: ['ivr-facilities-test'],
    queryFn: async () => {
      const res = await base44.functions.invoke('getFacilitiesFunction', {});
      return res.data.facility || res.data || [];
    },
  });

  const activeFacilities = (Array.isArray(facilitiesRes) ? facilitiesRes : []).filter(f => f.is_active && f.telnyx_number);

  const makeTestCallMutation = useMutation({
    mutationFn: async () => {
      return await base44.functions.invoke('makeIvrTestCall', {
        facilityId: selectedFacilityId,
        toNumber: testNumber,
      });
    },
    onSuccess: (res) => {
      toast({ title: 'Test call initiated', description: `Call ID: ${res.data.callId}` });
    },
    onError: (err) => {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    },
  });

  const getFacilityStatus = (facility) => {
    const hasWelcome = !!facility.welcome_audio_url;
    const hasRouting = facility.placement_number || facility.home_number;
    return { hasWelcome, hasRouting };
  };

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-3xl font-bold">IVR Test Call</h1>
        <p className="text-muted-foreground">Test your IVR system by making a real call</p>
      </div>

      <div className="grid gap-4">
        {/* Active Facilities */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm flex items-center gap-2">
              <Phone className="w-4 h-4" />
              Select Facility to Test
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {facilitiesLoading ? (
              <p className="text-sm text-muted-foreground">Loading facilities...</p>
            ) : activeFacilities.length === 0 ? (
              <div className="p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
                <p className="text-xs text-yellow-900">No active facilities with Telnyx numbers configured</p>
              </div>
            ) : (
              <div className="space-y-2">
                {activeFacilities.map((facility) => {
                  const { hasWelcome, hasRouting } = getFacilityStatus(facility);
                  const ready = hasWelcome && hasRouting;

                  return (
                    <button
                      key={facility.id}
                      onClick={() => setSelectedFacilityId(facility.id)}
                      className={`w-full p-3 rounded-lg border text-left transition-all ${
                        selectedFacilityId === facility.id
                          ? 'border-primary bg-primary/5'
                          : 'border-border hover:border-primary/50'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex-1">
                          <p className="font-semibold text-sm">{facility.name}</p>
                          <p className="text-xs text-muted-foreground">{facility.telnyx_number}</p>
                          <div className="flex gap-2 mt-1">
                            <Badge variant={hasWelcome ? 'default' : 'secondary'} className="text-xs">
                              {hasWelcome ? '✓' : '✗'} Welcome Audio
                            </Badge>
                            <Badge variant={hasRouting ? 'default' : 'secondary'} className="text-xs">
                              {hasRouting ? '✓' : '✗'} Routing
                            </Badge>
                          </div>
                        </div>
                        {ready && <CheckCircle className="w-4 h-4 text-green-600" />}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Test Call Input */}
        {selectedFacilityId && (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Initiate Test Call</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="testNumber" className="text-xs font-semibold">
                  Your Phone Number (for callback)
                </Label>
                <Input
                  id="testNumber"
                  placeholder="+1 916 555 1234"
                  value={testNumber}
                  onChange={(e) => setTestNumber(e.target.value)}
                  className="text-sm"
                />
                <p className="text-xs text-muted-foreground">
                  We'll call this number so you can test the IVR system live
                </p>
              </div>

              <Button
                onClick={() => makeTestCallMutation.mutate()}
                disabled={!testNumber || makeTestCallMutation.isPending}
                className="w-full"
              >
                {makeTestCallMutation.isPending ? (
                  <>
                    <Loader className="w-4 h-4 mr-2 animate-spin" />
                    Initiating Call...
                  </>
                ) : (
                  <>
                    <Phone className="w-4 h-4 mr-2" />
                    Make Test Call
                  </>
                )}
              </Button>

              <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg">
                <p className="text-xs text-blue-900">
                  <strong>What happens:</strong> You'll receive a call. Listen for the welcome message, press menu options, and verify you're routed correctly.
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Testing Checklist */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Testing Checklist</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm">
              <li className="flex gap-2">
                <span>📞</span> <span>Receive call on your test number</span>
              </li>
              <li className="flex gap-2">
                <span>🔊</span> <span>Hear the welcome message audio</span>
              </li>
              <li className="flex gap-2">
                <span>📱</span> <span>Press a menu digit (0, 1, 2, etc.)</span>
              </li>
              <li className="flex gap-2">
                <span>✓</span> <span>Call is routed to the correct destination</span>
              </li>
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}