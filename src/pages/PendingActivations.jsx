import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { differenceInHours, parseISO, format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import PageHeader from "@/components/PageHeader";
import { AlertCircle, Clock, Zap } from "lucide-react";

export default function PendingActivations() {
  const navigate = useNavigate();

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "pending-activations"],
    queryFn: () => base44.entities.Resident.list(),
    staleTime: 0,
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["assignments"],
    queryFn: () => base44.entities.Assignment.list(),
  });

  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["billing-profiles"],
    queryFn: () => base44.entities.BillingProfile.list(),
  });

  const { data: beds = [] } = useQuery({
    queryKey: ["beds"],
    queryFn: () => base44.entities.Bed.list(),
  });

  const { data: rooms = [] } = useQuery({
    queryKey: ["rooms"],
    queryFn: () => base44.entities.Room.list(),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  // Calculate pending activations with incomplete items
  const pendingActivations = useMemo(() => {
    const bedMap = Object.fromEntries(beds.map(b => [b.id, b]));
    const roomMap = Object.fromEntries(rooms.map(r => [r.id, r]));
    const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));

    return residents
      .map(resident => {
        const activeAssignment = assignments.find(
          a => a.resident_id === resident.id && a.status === "active"
        );
        if (!activeAssignment) return null;

        const bed = bedMap[activeAssignment.bed_id];
        const room = bed ? roomMap[bed.room_id] : null;
        const facility = room ? facilityMap[room.facility_id] : null;

        const moveInDate = activeAssignment.start_date ? parseISO(activeAssignment.start_date) : null;
        const hoursSinceMoveIn = moveInDate ? differenceInHours(new Date(), moveInDate) : 0;

        // Use activation_score from Resident record (calculated by backfill/sweep)
        // Treat null as incomplete (0) so they appear in the queue
        const activationScore = resident.activation_score ?? 0;

        // Determine incomplete items for display
        const activeBilling = billingProfiles.find(
          bp => bp.resident_id === resident.id && bp.status === "active"
        );
        const incompleteItems = [];
        if (!activeBilling) incompleteItems.push("No Billing Profile");
        else if (!activeBilling.billing_active || !activeBilling.recurring_enabled) incompleteItems.push("Billing Not Active");
        if (activeBilling?.authorization_required && !activeBilling.authorization_start_date) incompleteItems.push("Auth Missing");
        if (!activeBilling?.billing_contact_name && !activeBilling?.billing_contact_id) incompleteItems.push("No Billing Contact");

        return {
          resident,
          assignment: activeAssignment,
          facility,
          moveInDate,
          hoursSinceMoveIn,
          activationScore,
          incompleteItems,
        };
      })
      .filter(item => {
        if (!item) return false;
        // Only show residents who are actually in a "needs activation" state
        // Valid pre-activation statuses: placed, pending, in_person_complete, decision_pending
        const PRE_ACTIVATION_STATUSES = ["placed", "pending", "in_person_complete", "decision_pending", "facility_tour"];
        if (!PRE_ACTIVATION_STATUSES.includes(item.resident.status)) return false;
        if (item.activationScore >= 100) return false;
        // Exclude residents who have any active billing profile (wizard complete or imported)
        const hasActiveBilling = billingProfiles.some(
          bp => bp.resident_id === item.resident.id && bp.status === "active" && bp.billing_active === true
        );
        if (hasActiveBilling) return false;
        return true;
      })
      .sort((a, b) => b.hoursSinceMoveIn - a.hoursSinceMoveIn);
  }, [residents, assignments, billingProfiles, beds, rooms, facilities]);

  const breachedSLA = pendingActivations.filter(item => item.hoursSinceMoveIn > 24);
  const atRiskSLA = pendingActivations.filter(item => item.hoursSinceMoveIn > 12 && item.hoursSinceMoveIn <= 24);

  return (
    <div>
      <PageHeader
        title="Pending Activations"
        description="Residents with incomplete billing setup — activate within 24h of move-in"
      />

      {/* SLA Alert Banners */}
      {breachedSLA.length > 0 && (
        <div className="mb-4 p-4 bg-red-50 border border-red-300 rounded-lg flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-red-600 mt-0.5 flex-shrink-0" />
          <div>
            <p className="font-semibold text-red-800">{breachedSLA.length} SLA Breached</p>
            <p className="text-sm text-red-700">Activation overdue by more than 24 hours</p>
          </div>
        </div>
      )}

      {atRiskSLA.length > 0 && (
        <div className="mb-4 p-4 bg-amber-50 border border-amber-300 rounded-lg flex items-start gap-3">
          <Clock className="w-5 h-5 text-amber-600 mt-0.5 flex-shrink-0" />
          <div>
            <p className="font-semibold text-amber-800">{atRiskSLA.length} At Risk (SLA expires soon)</p>
            <p className="text-sm text-amber-700">Less than 12 hours to complete activation</p>
          </div>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-3 gap-4 mb-6">
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">Total Pending</p>
            <p className="text-3xl font-bold text-foreground mt-2">{pendingActivations.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">SLA Breached</p>
            <p className="text-3xl font-bold text-red-600 mt-2">{breachedSLA.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">At Risk</p>
            <p className="text-3xl font-bold text-amber-600 mt-2">{atRiskSLA.length}</p>
          </CardContent>
        </Card>
      </div>

      {/* Table */}
      <Card>
        <CardHeader>
          <CardTitle>Activation Queue</CardTitle>
        </CardHeader>
        <CardContent>
          {pendingActivations.length === 0 ? (
            <div className="flex items-center justify-center py-12">
              <div className="text-center">
                <Zap className="w-12 h-12 text-emerald-600 mx-auto mb-3" />
                <p className="text-lg font-semibold text-foreground">All caught up!</p>
                <p className="text-sm text-muted-foreground mt-1">No pending activations.</p>
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b">
                  <tr>
                    <th className="text-left py-3 px-4 font-semibold">Resident</th>
                    <th className="text-left py-3 px-4 font-semibold">Facility</th>
                    <th className="text-left py-3 px-4 font-semibold">Move-In Date</th>
                    <th className="text-center py-3 px-4 font-semibold">Hours Since Move-In</th>
                    <th className="text-center py-3 px-4 font-semibold">Score</th>
                    <th className="text-left py-3 px-4 font-semibold">Incomplete Items</th>
                    <th className="text-center py-3 px-4 font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingActivations.map(item => {
                    const isBreached = item.hoursSinceMoveIn > 24;
                    const isAtRisk = item.hoursSinceMoveIn > 12 && item.hoursSinceMoveIn <= 24;
                    return (
                      <tr
                        key={item.resident.id}
                        className={`border-b ${
                          isBreached ? "bg-red-50" : isAtRisk ? "bg-amber-50" : ""
                        } hover:bg-muted/30 transition`}
                      >
                        <td className="py-3 px-4 font-medium">{item.resident.first_name} {item.resident.last_name}</td>
                        <td className="py-3 px-4">{item.facility?.name || "—"}</td>
                        <td className="py-3 px-4">
                          {item.moveInDate ? format(item.moveInDate, "MMM d, yyyy") : "—"}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span className={isBreached ? "font-bold text-red-600" : isAtRisk ? "font-bold text-amber-600" : ""}>
                            {Math.round(item.hoursSinceMoveIn)}h
                          </span>
                        </td>
                        <td className="py-3 px-4 text-center">
                          <Badge
                            className={`${
                              item.activationScore >= 75
                                ? "bg-amber-100 text-amber-700"
                                : "bg-red-100 text-red-700"
                            }`}
                          >
                            {item.activationScore}%
                          </Badge>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex flex-wrap gap-1">
                            {item.incompleteItems.map(item => (
                              <Badge key={item} variant="outline" className="text-xs">
                                {item}
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-center">
                          <Button
                            size="sm"
                            onClick={() => navigate(`/activation/${item.resident.id}`)}
                            className="bg-primary hover:bg-primary/90 text-xs"
                          >
                            Activate
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}