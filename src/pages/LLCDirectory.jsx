import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Upload, Building2, MapPin, AlertCircle, CheckCircle2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useToast } from '@/components/ui/use-toast';

function ImportDialog({ isOpen, onClose, onSuccess }) {
  const fileRef = useRef(null);
  const { toast } = useToast();
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);

  const handleFileSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImporting(true);
    try {
      const csvText = await file.text();
      const res = await base44.functions.invoke('importLLCDirectory', { csvText });
      
      setImportResult(res.data);
      
      if (res.data.success) {
        toast({
          title: 'Import successful',
          description: `Created ${res.data.llcsCreated} LLCs and ${res.data.facilitiesCreated} facilities`,
        });
        onSuccess();
      }
    } catch (err) {
      toast({
        title: 'Import failed',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import LLC Directory</DialogTitle>
          <DialogDescription>Upload a CSV file with LLC and facility data</DialogDescription>
        </DialogHeader>

        {!importResult ? (
          <div className="space-y-4">
            <div className="border-2 border-dashed border-border rounded-lg p-8 text-center">
              <input
                ref={fileRef}
                type="file"
                accept=".csv"
                onChange={handleFileSelect}
                disabled={importing}
                className="hidden"
              />
              <Button
                variant="outline"
                onClick={() => fileRef.current?.click()}
                disabled={importing}
                className="gap-2"
              >
                <Upload className="w-4 h-4" />
                {importing ? 'Importing...' : 'Select CSV File'}
              </Button>
              <p className="text-xs text-muted-foreground mt-2">
                Required columns: LLC, DBA/Facility, FEIN, Principal Address, Licensee, CCLD, CAPACITY, Home #, FULL SITE ADDRESS, CARE HOME LICENSE #
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <Alert className={importResult.success ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}>
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                {importResult.success ? (
                  <>
                    <strong>Import complete!</strong> Created {importResult.llcsCreated} LLCs,{' '}
                    {importResult.facilitiesCreated} facilities, updated {importResult.facilitiesUpdated} facilities,
                    skipped {importResult.skipped} blank rows.
                  </>
                ) : (
                  <>
                    <strong>Import failed:</strong> {importResult.error}
                  </>
                )}
              </AlertDescription>
            </Alert>

            {importResult.errors?.length > 0 && (
              <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                <p className="font-semibold text-sm mb-2">Errors ({importResult.errors.length}):</p>
                <div className="space-y-1 max-h-40 overflow-y-auto text-xs">
                  {importResult.errors.map((err, i) => (
                    <div key={i} className="text-yellow-700">
                      Row {err.row}: {err.llc} / {err.facility} — {err.error}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function LLCDirectory() {
  const qc = useQueryClient();
  const [importOpen, setImportOpen] = useState(false);

  const { data: llcs = [], isLoading: loadingLLCs } = useQuery({
    queryKey: ['llc-directory'],
    queryFn: () => base44.entities.LLC.list('-created_date', 100),
  });

  const { data: facilities = {}, isLoading: loadingFacilities } = useQuery({
    queryKey: ['facility-directory'],
    queryFn: async () => {
      const allFacilities = await listAll("FacilityDirectory", '');
      const byLLC = {};
      allFacilities.forEach(f => {
        if (!byLLC[f.parent_llc_id]) byLLC[f.parent_llc_id] = [];
        byLLC[f.parent_llc_id].push(f);
      });
      return byLLC;
    },
  });

  const handleImportSuccess = () => {
    setImportOpen(false);
    qc.invalidateQueries({ queryKey: ['llc-directory'] });
    qc.invalidateQueries({ queryKey: ['facility-directory'] });
  };

  if (loadingLLCs || loadingFacilities) {
    return (
      <div className="flex justify-center py-12">
        <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold mb-2">LLC Directory</h1>
        <p className="text-muted-foreground">Manage LLCs and their facilities</p>
      </div>

      <Button onClick={() => setImportOpen(true)} size="lg" className="gap-2">
        <Upload className="w-4 h-4" />
        Import CSV
      </Button>

      <div className="grid gap-4">
        {llcs.map(llc => (
          <Card key={llc.id}>
            <CardHeader>
              <div className="flex items-start justify-between">
                <div>
                  {/* This card also shows the FEIN, so it leads with the LEGAL
                      name (llc.name); the DBA / operating name is a subtitle. */}
                  <CardTitle className="flex items-center gap-2">
                    <Building2 className="w-5 h-5 text-primary" />
                    {llc.name}
                  </CardTitle>
                  {llc.dba_name?.trim() && (
                    <p className="text-sm text-muted-foreground mt-1">DBA: {llc.dba_name.trim()}</p>
                  )}
                  {llc.llc_id && <Badge variant="outline" className="mt-2">{llc.llc_id}</Badge>}
                </div>
              </div>
              {llc.ein && <p className="text-xs text-muted-foreground mt-2">FEIN: {llc.ein}</p>}
              {llc.licensee && <p className="text-xs text-muted-foreground">Licensee: {llc.licensee}</p>}
            </CardHeader>
            <CardContent className="space-y-4">
              {llc.principal_address && (
                <div className="flex gap-2 text-sm">
                  <MapPin className="w-4 h-4 text-muted-foreground mt-0.5" />
                  <span className="text-muted-foreground">{llc.principal_address}</span>
                </div>
              )}

              {facilities[llc.id]?.length > 0 ? (
                <div className="mt-4 pt-4 border-t">
                  <p className="font-semibold text-sm mb-3">Facilities ({facilities[llc.id].length})</p>
                  <div className="space-y-2">
                    {facilities[llc.id].map(facility => (
                      <div key={facility.id} className="bg-muted/30 p-3 rounded-md">
                        <p className="font-medium text-sm">{facility.facility_name}</p>
                        <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground mt-2">
                          {facility.capacity && <p>Capacity: {facility.capacity}</p>}
                          {facility.home_number && <p>Home #: {facility.home_number}</p>}
                          {facility.care_home_license_number && (
                            <p>License: {facility.care_home_license_number}</p>
                          )}
                          {facility.full_site_address && <p className="col-span-2">Address: {facility.full_site_address}</p>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground italic">No facilities linked</p>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {llcs.length === 0 && (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <Building2 className="w-12 h-12 text-muted-foreground/30 mb-3" />
            <p className="text-muted-foreground">No LLCs yet. Click "Import CSV" to add them.</p>
          </CardContent>
        </Card>
      )}

      <ImportDialog isOpen={importOpen} onClose={() => setImportOpen(false)} onSuccess={handleImportSuccess} />
    </div>
  );
}