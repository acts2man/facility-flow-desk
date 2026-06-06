/**
 * BillingEntityAudit
 * Audit and fix Facilities missing billing_entity_id
 */
import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import FacilityBillingEntityModal from "@/components/billing/FacilityBillingEntityModal";

export default function BillingEntityAudit() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showAll, setShowAll] = useState(false);
  const [selectedFacilityId, setSelectedFacilityId] = useState(null);
  const [showModal, setShowModal] = useState(false);

  // Fetch facilities and billing entities
  const { data: facilities = [], isLoading: facilitiesLoading } = useQuery({
    queryKey: ["facilities-all"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const { data: billingEntities = [], isLoading: entitiesLoading } = useQuery({
    queryKey: ["billing-entities-all"],
    queryFn: () => base44.entities.BillingEntity.list(),
  });

  // Calculate summary
  const missingCount = useMemo(
    () => facilities.filter(f => !f.billing_entity_id).length,
    [facilities]
  );

  // Filter logic
  const displayedFacilities = useMemo(() => {
    let result = facilities;
    if (!showAll) {
      result = result.filter(f => !f.billing_entity_id);
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }, [facilities, showAll]);

  // Entity map for quick lookup
  const entityMap = useMemo(
    () => Object.fromEntries(billingEntities.map(e => [e.id, e])),
    [billingEntities]
  );

  const selectedFacility = useMemo(
    () => facilities.find(f => f.id === selectedFacilityId),
    [facilities, selectedFacilityId]
  );

  const isLoading = facilitiesLoading || entitiesLoading;

  if (isLoading) {
    return (
      <div className="fixed inset-0 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Billing Entity Audit"
        description="Ensure all facilities are properly configured with billing entities"
      />

      {/* Summary */}
      {missingCount > 0 && (
        <Card className="mb-4 border-red-200 bg-red-50">
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <AlertCircle className="w-6 h-6 text-red-600 flex-shrink-0" />
              <div className="flex-1">
                <p className="font-semibold text-red-700">
                  {missingCount} Facility(ies) Missing Billing Entity
                </p>
                <p className="text-sm text-red-600 mt-0.5">
                  Invoices cannot be sent until all facilities are assigned a billing entity.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Controls */}
      <Card className="mb-4">
        <CardContent className="pt-6">
          <div className="flex items-center justify-between">
            <div className="text-sm">
              <p className="font-medium">
                Showing {displayedFacilities.length} of {facilities.length} facilities
              </p>
            </div>
            <Button
              variant={showAll ? "default" : "outline"}
              size="sm"
              onClick={() => setShowAll(!showAll)}
            >
              {showAll ? "Show Missing Only" : "Show All"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Facilities</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Facility Name</TableHead>
                  <TableHead>Billing Entity</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-20">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayedFacilities.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center text-sm text-muted-foreground py-8">
                      {showAll
                        ? "No facilities found"
                        : "All facilities have been assigned a billing entity! ✓"}
                    </TableCell>
                  </TableRow>
                ) : (
                  displayedFacilities.map(facility => {
                    const entity = entityMap[facility.billing_entity_id];
                    const isMissing = !facility.billing_entity_id;

                    return (
                      <TableRow key={facility.id} className={isMissing ? "bg-red-50" : ""}>
                        <TableCell className="font-medium text-sm">{facility.name}</TableCell>
                        <TableCell className="text-sm">
                          {isMissing ? (
                            <span className="text-red-600 font-medium">Missing</span>
                          ) : (
                            <span>{entity?.display_name || "Unknown"}</span>
                          )}
                        </TableCell>
                        <TableCell>
                          {isMissing ? (
                            <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200">
                              <AlertCircle className="w-3 h-3 mr-1" />
                              Missing
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">
                              <CheckCircle2 className="w-3 h-3 mr-1" />
                              OK
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                         <Button
                           variant="outline"
                           size="sm"
                           className="text-xs h-7"
                           onClick={() => {
                             setSelectedFacilityId(facility.id);
                             setShowModal(true);
                           }}
                         >
                           {isMissing ? "Fix" : "Edit"}
                         </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Edit Modal */}
      {showModal && selectedFacility && (
        <FacilityBillingEntityModal
          facility={selectedFacility}
          billingEntities={billingEntities}
          onClose={() => {
            setShowModal(false);
            setSelectedFacilityId(null);
          }}
          onSuccess={() => {
            qc.invalidateQueries({ queryKey: ["facilities-all"] });
            setShowModal(false);
            setSelectedFacilityId(null);
            toast({ title: "Billing entity assigned" });
          }}
        />
      )}
    </div>
  );
}