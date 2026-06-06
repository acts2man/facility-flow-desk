import React, { useState, useEffect } from 'react';
import { base44 } from '@/api/base44Client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/use-toast';
import { CheckCircle, AlertCircle, Loader, Database, Zap } from 'lucide-react';

export default function IvrSetupWizard() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [verification, setVerification] = useState(null);
  const [initResult, setInitResult] = useState(null);

  const runVerification = async () => {
    setLoading(true);
    try {
      const res = await base44.functions.invoke('verifyIvrSetup', {});
      setVerification(res.data);
    } catch (err) {
      toast({ title: 'Verification failed', description: err.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  const initializeBuckets = async () => {
    setLoading(true);
    try {
      const res = await base44.functions.invoke('initializeSupabaseBuckets', {});
      setInitResult(res.data);
      toast({ title: 'Buckets initialized', description: 'Supabase storage ready' });
      setTimeout(runVerification, 1000);
    } catch (err) {
      toast({ title: 'Initialization failed', description: err.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runVerification();
  }, []);

  const StatusBadge = ({ status }) => {
    if (!status) return <Badge variant="outline">—</Badge>;
    if (status === 'ok')
      return <Badge className="bg-green-600">✓ Ready</Badge>;
    if (status === 'incomplete')
      return <Badge variant="outline" className="border-amber-300 text-amber-700">⚠ Incomplete</Badge>;
    return <Badge variant="destructive">✗ Error</Badge>;
  };

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Zap className="w-5 h-5" />
            IVR System Setup Verification
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {!verification && loading ? (
            <div className="flex items-center gap-3">
              <Loader className="w-4 h-4 animate-spin" />
              Running verification...
            </div>
          ) : (
            <>
              {verification && verification.checks && (
                <div className="space-y-4">
                  <div className="text-sm text-muted-foreground">
                    Last checked: {new Date(verification.timestamp).toLocaleString()}
                  </div>

                  {/* Facility Entity */}
                  <div className="border rounded-lg p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Database className="w-4 h-4" />
                        <span className="font-semibold text-sm">Facility Entity</span>
                      </div>
                      <StatusBadge status={verification.checks?.facility_entity?.status} />
                    </div>
                    {verification.checks?.facility_entity?.missing_fields?.length > 0 && (
                      <div className="text-xs text-red-600">
                        Missing: {verification.checks.facility_entity.missing_fields.join(', ')}
                      </div>
                    )}
                  </div>

                  {/* FacilityIvrOption Entity */}
                  <div className="border rounded-lg p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sm">FacilityIvrOption Entity</span>
                      <StatusBadge status={verification.checks?.facility_ivr_option?.status} />
                    </div>
                    {verification.checks?.facility_ivr_option?.status === 'error' && (
                      <div className="text-xs text-amber-600">
                        {verification.checks.facility_ivr_option.message}
                      </div>
                    )}
                  </div>

                  {/* Supabase Connection */}
                  <div className="border rounded-lg p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sm">Supabase Connection</span>
                      <StatusBadge status={verification.checks?.supabase_connection?.status} />
                    </div>
                  </div>

                  {/* Buckets */}
                  <div className="border rounded-lg p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sm">Storage Buckets</span>
                      <StatusBadge status={verification.checks?.supabase_buckets?.status} />
                    </div>
                    {verification.checks?.supabase_buckets?.missing?.length > 0 && (
                      <>
                        <div className="text-xs text-amber-600">
                          Missing: {verification.checks.supabase_buckets.missing.join(', ')}
                        </div>
                        <Button onClick={initializeBuckets} disabled={loading} className="mt-2">
                          {loading ? 'Initializing...' : 'Create Buckets Now'}
                        </Button>
                      </>
                    )}
                    {verification.checks?.supabase_buckets?.status === 'ok' && (
                      <div className="text-xs text-green-600">
                        Buckets available: {verification.checks.supabase_buckets.existing.join(', ')}
                      </div>
                    )}
                  </div>

                  {/* Sample Data */}
                  <div className="border rounded-lg p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sm">Sample Facilities</span>
                      <Badge variant="outline">
                        {verification.checks.sample_data?.facility_count || 0} facilities
                      </Badge>
                    </div>
                  </div>
                </div>
              )}

              {initResult && initResult.buckets && (
                <div className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-lg space-y-2">
                  <div className="font-semibold text-sm flex items-center gap-2 text-blue-900">
                    <CheckCircle className="w-4 h-4" />
                    Bucket Initialization Results
                  </div>
                  <div className="space-y-1 text-xs">
                    {initResult.buckets.map((b) => (
                      <div key={b.bucket} className="flex items-center gap-2">
                        {b.status === 'created' && <span className="text-green-600">✓</span>}
                        {b.status === 'already_exists' && <span className="text-blue-600">◆</span>}
                        {b.status === 'error' && <span className="text-red-600">✗</span>}
                        <span>
                          {b.bucket}: {b.status}
                          {b.message && ` (${b.message})`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {verification?.next_steps && (
                <div className="mt-4 p-4 bg-amber-50 border border-amber-200 rounded-lg space-y-2">
                  <div className="font-semibold text-sm flex items-center gap-2 text-amber-900">
                    <AlertCircle className="w-4 h-4" />
                    Next Steps
                  </div>
                  <ul className="space-y-1 text-xs text-amber-900">
                    {verification.next_steps.map((step, i) => (
                      <li key={i}>→ {step}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex gap-3">
                <Button onClick={runVerification} disabled={loading} variant="outline">
                  {loading ? 'Checking...' : 'Re-check Status'}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}