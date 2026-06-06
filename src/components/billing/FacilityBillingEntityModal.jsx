/**
 * FacilityBillingEntityModal
 * Modal to assign a billing entity to a facility
 */
import React, { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { AlertCircle } from "lucide-react";

export default function FacilityBillingEntityModal({
  facility,
  billingEntities,
  onClose,
  onSuccess,
}) {
  const { toast } = useToast();
  const [selectedEntityId, setSelectedEntityId] = useState("");

  const mutation = useMutation({
    mutationFn: async () => {
      if (!selectedEntityId) {
        throw new Error("Please select a billing entity");
      }

      await base44.entities.Facility.update(facility.id, {
        billing_entity_id: selectedEntityId,
      });
    },
    onSuccess: () => {
      onSuccess?.();
    },
    onError: (err) => {
      toast({
        title: "Error",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  return (
    <Dialog open={true} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Assign Billing Entity</DialogTitle>
          <DialogDescription>
            Assign a billing entity to <strong>{facility.name}</strong>
          </DialogDescription>
        </DialogHeader>

        {/* Alert */}
        <div className="flex gap-3 p-3 bg-amber-50 border border-amber-200 rounded-lg">
          <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-amber-800">
            This facility is missing a billing entity. Invoices cannot be sent until this is resolved.
          </p>
        </div>

        {/* Facility Info */}
        <div className="space-y-2 p-3 bg-muted/50 rounded-lg">
          <p className="text-xs text-muted-foreground">Facility</p>
          <p className="font-medium">{facility.name}</p>
          {facility.address && (
            <p className="text-sm text-muted-foreground">{facility.address}</p>
          )}
        </div>

        {/* Entity Selector */}
        <div className="space-y-2">
          <p className="text-sm font-medium">Select Billing Entity *</p>
          <Select value={selectedEntityId} onValueChange={setSelectedEntityId}>
            <SelectTrigger>
              <SelectValue placeholder="Choose a billing entity..." />
            </SelectTrigger>
            <SelectContent>
              {billingEntities.map(entity => (
                <SelectItem key={entity.id} value={entity.id}>
                  {entity.display_name}
                  {entity.legal_name && ` (${entity.legal_name})`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Help text */}
        <p className="text-xs text-muted-foreground">
          The selected billing entity will appear on all invoices for this facility as "Make checks payable to".
        </p>

        {/* Actions */}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => mutation.mutate()}
            disabled={!selectedEntityId || mutation.isPending}
          >
            {mutation.isPending ? "Saving..." : "Assign"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}