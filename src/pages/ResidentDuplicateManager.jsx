import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle, RefreshCw, GitMerge, AlertCircle } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import PageHeader from "@/components/PageHeader";

export default function ResidentDuplicateManager() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [duplicates, setDuplicates] = useState(null);
  const [merging, setMerging] = useState(false);
  const [confirmMerge, setConfirmMerge] = useState(null);

  const handleRegenerate = async () => {
    setRegenerating(true);
    try {
      const response = await base44.functions.invoke("regenerateResidentMatchKeys", {});
      toast({
        title: "Match keys regenerated",
        description: `Updated ${response.data.updated} residents, skipped ${response.data.skipped}`,
      });
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setRegenerating(false);
  };

  const handleDetect = async () => {
    setLoading(true);
    try {
      const response = await base44.functions.invoke("detectResidentDuplicates", {});
      setDuplicates(response.data);
      toast({
        title: "Detection complete",
        description: `Found ${response.data.duplicateCount} duplicate groups affecting ${response.data.affectedResidents} residents`,
      });
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setLoading(false);
  };

  const handleMerge = async () => {
    if (!confirmMerge) return;

    setMerging(true);
    try {
      const { group, primaryId } = confirmMerge;
      const duplicateIds = group.residents.filter(r => r.id !== primaryId).map(r => r.id);

      const response = await base44.functions.invoke("mergeDuplicateResidents", {
        primaryResidentId: primaryId,
        duplicateResidentIds: duplicateIds,
      });

      toast({
        title: "Merge successful",
        description: `Reassigned ${response.data.reassignedAssignments} assignments and ${response.data.reassignedBillingProfiles} billing profiles`,
      });

      // Refresh the duplicate list
      handleDetect();
      setConfirmMerge(null);
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setMerging(false);
  };

  return (
    <div>
      <PageHeader
        title="Resident Duplicate Manager"
        description="Detect and merge duplicate resident records"
      />

      <Alert className="mb-6 border-blue-200 bg-blue-50">
        <AlertCircle className="w-4 h-4 text-blue-600" />
        <AlertDescription className="text-sm text-blue-800">
          <p className="font-medium mb-2">First time setup:</p>
          <p className="mb-3">Click "Regenerate Match Keys" to populate match keys on all existing residents. This is required once to enable duplicate detection.</p>
          <Button onClick={handleRegenerate} disabled={regenerating} variant="outline" size="sm" className="border-blue-300 hover:bg-blue-100">
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
            {regenerating ? "Regenerating..." : "Regenerate Match Keys"}
          </Button>
        </AlertDescription>
      </Alert>

      <Button onClick={handleDetect} disabled={loading} className="mb-6">
        <RefreshCw className="w-4 h-4 mr-2" />
        {loading ? "Scanning..." : "Scan for Duplicates"}
      </Button>

      {duplicates && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle className="text-base">Summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="grid grid-cols-3 gap-4">
              <div className="bg-slate-50 rounded-lg p-3">
                <div className="text-2xl font-bold">{duplicates.totalResidents}</div>
                <div className="text-xs text-muted-foreground">Total Residents</div>
              </div>
              <div className="bg-red-50 rounded-lg p-3">
                <div className="text-2xl font-bold text-red-700">{duplicates.duplicateCount}</div>
                <div className="text-xs text-red-600">Duplicate Groups</div>
              </div>
              <div className="bg-amber-50 rounded-lg p-3">
                <div className="text-2xl font-bold text-amber-700">{duplicates.affectedResidents}</div>
                <div className="text-xs text-amber-600">Affected Residents</div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {duplicates && duplicates.duplicateCount > 0 && (
        <div className="space-y-4">
          {duplicates.duplicateGroups.map((group, idx) => (
            <Card key={idx} className="border-amber-200">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm">Duplicate Group {idx + 1}</CardTitle>
                  <Badge variant="outline" className="bg-amber-50">
                    {group.count} records
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <Alert>
                  <AlertTriangle className="w-4 h-4" />
                  <AlertDescription className="text-xs">
                    Match Key: <code className="bg-slate-100 px-1 rounded">{group.matchKey}</code>
                  </AlertDescription>
                </Alert>

                <div className="space-y-2">
                  {group.residents.map((resident, i) => (
                    <div key={resident.id} className="border rounded-lg p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-medium text-sm">{resident.name}</p>
                          <p className="text-xs text-muted-foreground">DOB: {resident.dateOfBirth}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          {resident.isOldest && (
                            <Badge className="bg-green-100 text-green-800 border-0">
                              ✓ Will Keep
                            </Badge>
                          )}
                          <Badge variant="outline" className="text-xs">
                            {resident.status}
                          </Badge>
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground">Created: {resident.createdDate?.slice(0, 10)}</p>
                    </div>
                  ))}
                </div>

                <Button
                  onClick={() =>
                    setConfirmMerge({
                      group,
                      primaryId: group.residents.find(r => r.isOldest).id,
                    })
                  }
                  className="w-full"
                  size="sm"
                >
                  <GitMerge className="w-4 h-4 mr-2" />
                  Merge Duplicates
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {duplicates && duplicates.duplicateCount === 0 && (
        <Card className="border-green-200 bg-green-50">
          <CardContent className="pt-6">
            <p className="text-green-800 text-sm">✓ No duplicate residents found!</p>
          </CardContent>
        </Card>
      )}

      <AlertDialog open={!!confirmMerge} onOpenChange={() => setConfirmMerge(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Merge</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmMerge && (
                <div className="space-y-3 mt-3">
                  <p>This will:</p>
                  <ul className="list-disc list-inside text-xs space-y-1 ml-2">
                    <li>Keep: <strong>{confirmMerge.group.residents.find(r => r.isOldest).name}</strong></li>
                    <li>Delete: {confirmMerge.group.residents.filter(r => !r.isOldest).map(r => r.name).join(", ")}</li>
                    <li>Reassign all assignments and billing profiles to the primary record</li>
                  </ul>
                </div>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={merging}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleMerge} disabled={merging} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {merging ? "Merging..." : "Proceed with Merge"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}