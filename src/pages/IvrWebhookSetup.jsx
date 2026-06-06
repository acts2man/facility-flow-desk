import React, { useState, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/use-toast';
import { AlertCircle, CheckCircle, Copy, ExternalLink } from 'lucide-react';

export default function IvrWebhookSetup() {
  const { toast } = useToast();
  const [webhookUrl, setWebhookUrl] = useState('');
  const [registering, setRegistering] = useState(false);

  // Get the actual function endpoint URL
  const appId = new URLSearchParams(window.location.search).get('appId') || 'ivr-handler';
  const baseUrl = window.location.origin;
  const functionUrl = `${baseUrl}/api/functions/telnyxIvrHandler`;

  const { data: facilities } = useQuery({
    queryKey: ['ivr-facilities-webhook'],
    queryFn: async () => {
      const res = await base44.functions.invoke('getFacilitiesFunction', {});
      return Array.isArray(res.data) ? res.data : res.data.facility || [];
    },
  });

  const activeFacilities = useMemo(() => {
    return (facilities || []).filter(f => f.is_active && f.telnyx_number);
  }, [facilities]);

  const handleRegisterWebhook = async () => {
    if (!webhookUrl.trim()) {
      toast({ title: 'Error', description: 'Webhook URL is required', variant: 'destructive' });
      return;
    }

    setRegistering(true);
    try {
      const res = await base44.functions.invoke('registerTelnyxWebhook', {
        webhookUrl: webhookUrl,
      });

      if (res.data.success) {
        toast({
          title: 'Success',
          description: `Webhook registered: ${res.data.webhookId}`,
        });
        setWebhookUrl('');
      } else {
        toast({
          title: 'Error',
          description: res.data.error || 'Failed to register webhook',
          variant: 'destructive',
        });
      }
    } catch (err) {
      toast({
        title: 'Error',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setRegistering(false);
    }
  };

  const copyToClipboard = (text) => {
    navigator.clipboard.writeText(text);
    toast({ title: 'Copied to clipboard' });
  };

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-3xl font-bold">IVR Webhook Setup</h1>
        <p className="text-muted-foreground">Register the webhook to enable live call routing</p>
      </div>

      {/* Active Facilities Status */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Active Facilities</CardTitle>
        </CardHeader>
        <CardContent>
          {activeFacilities.length === 0 ? (
            <div className="p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
              <p className="text-xs text-yellow-900">No active facilities with Telnyx numbers</p>
            </div>
          ) : (
            <div className="space-y-2">
              {activeFacilities.map((facility) => (
                <div key={facility.id} className="p-3 border rounded-lg bg-green-50">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-semibold text-sm">{facility.name}</p>
                      <p className="text-xs text-muted-foreground">{facility.telnyx_number}</p>
                    </div>
                    <CheckCircle className="w-4 h-4 text-green-600" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Webhook URL to Register */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Function Webhook URL</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            This is the endpoint that handles incoming calls. Register this URL in Telnyx's dashboard.
          </p>
          <div className="flex gap-2">
            <Input
              readOnly
              value={functionUrl}
              className="text-xs bg-muted/50"
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => copyToClipboard(functionUrl)}
              className="shrink-0"
            >
              <Copy className="w-3 h-3" />
            </Button>
          </div>
          <p className="text-xs text-blue-900 bg-blue-50 p-2 rounded border border-blue-200">
            <strong>Telnyx Dashboard:</strong> Go to Messaging &gt; Webhooks and add this URL to receive call events
          </p>
        </CardContent>
      </Card>

      {/* Manual Webhook Registration */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Register Webhook via API</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Alternatively, paste the webhook URL below to register it automatically.
          </p>
          <Input
            placeholder="https://..."
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            className="text-xs"
          />
          <Button
            onClick={handleRegisterWebhook}
            disabled={!webhookUrl || registering}
            className="w-full"
          >
            {registering ? 'Registering...' : 'Register Webhook'}
          </Button>
        </CardContent>
      </Card>

      {/* Instructions */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Setup Steps</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="flex gap-2">
            <span className="font-bold text-primary">1.</span>
            <span>Ensure facility is active with Telnyx phone number</span>
          </div>
          <div className="flex gap-2">
            <span className="font-bold text-primary">2.</span>
            <span>Upload welcome and routing audio files</span>
          </div>
          <div className="flex gap-2">
            <span className="font-bold text-primary">3.</span>
            <span>Copy the function webhook URL above</span>
          </div>
          <div className="flex gap-2">
            <span className="font-bold text-primary">4.</span>
            <span>Register in Telnyx dashboard or paste here</span>
          </div>
          <div className="flex gap-2">
            <span className="font-bold text-primary">5.</span>
            <span>Call the Telnyx number to test</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}