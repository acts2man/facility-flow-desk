import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { AlertTriangle, Plus, Trash2, CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";

export default function DefaultExpenseProfileManager({ facilityId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedCategory, setSelectedCategory] = useState("");
  const [percentage, setPercentage] = useState("");

  const { data: profiles = [], isLoading: loadingProfiles } = useQuery({
    queryKey: ["default-expense-profiles", facilityId],
    queryFn: () => base44.entities.DefaultExpenseProfile.filter({ facility_id: facilityId }),
    enabled: !!facilityId,
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => base44.entities.ExpenseCategory.list(),
  });

  const totalPercentage = useMemo(() => {
    return profiles.reduce((sum, p) => sum + (p.default_percentage || 0), 0);
  }, [profiles]);

  const isValid = totalPercentage === 100;
  const availableCategories = categories.filter(
    c => !profiles.find(p => p.expense_category_id === c.id)
  );

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!selectedCategory || !percentage) {
        throw new Error("Category and percentage required");
      }

      const pct = parseFloat(percentage);
      if (isNaN(pct) || pct <= 0 || pct > 100) {
        throw new Error("Percentage must be between 0 and 100");
      }

      if (totalPercentage + pct > 100) {
        throw new Error(`Adding ${pct}% would exceed 100% total`);
      }

      await base44.entities.DefaultExpenseProfile.create({
        facility_id: facilityId,
        expense_category_id: selectedCategory,
        default_percentage: pct,
        priority_order: profiles.length + 1,
      });

      setSelectedCategory("");
      setPercentage("");
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["default-expense-profiles", facilityId] });
      toast({ title: "Profile added" });
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (profileId) => base44.entities.DefaultExpenseProfile.delete(profileId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["default-expense-profiles", facilityId] });
      toast({ title: "Profile removed" });
    },
  });

  if (loadingProfiles) {
    return (
      <Card>
        <CardContent className="p-6 flex justify-center">
          <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-base">Default Expense Allocation</CardTitle>
          <div className="flex items-center gap-2">
            {isValid ? (
              <Badge className="bg-green-100 text-green-700">✓ Valid (100%)</Badge>
            ) : (
              <Badge className="bg-red-100 text-red-700">⚠ {totalPercentage}% (need 100%)</Badge>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Validation Alert */}
        {!isValid && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 flex-shrink-0" />
            <div>
              <p className="text-sm font-medium text-red-900">Invalid Configuration</p>
              <p className="text-xs text-red-700 mt-1">
                Default expense profiles must total exactly 100%. Currently {totalPercentage}%.
              </p>
            </div>
          </div>
        )}

        {/* Profile List */}
        {profiles.length === 0 ? (
          <div className="text-center py-8">
            <p className="text-sm text-muted-foreground">No default profiles configured</p>
          </div>
        ) : (
          <div className="space-y-2">
            {profiles.map(profile => {
              const category = categories.find(c => c.id === profile.expense_category_id);
              return (
                <div
                  key={profile.id}
                  className="flex items-center justify-between p-3 border border-border rounded-lg bg-muted/20"
                >
                  <div className="flex-1">
                    <p className="text-sm font-medium">{category?.name || "Unknown"}</p>
                    <p className="text-xs text-muted-foreground">Priority: {profile.priority_order}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <p className="text-sm font-semibold text-primary">{profile.default_percentage}%</p>
                    </div>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="w-8 h-8 text-destructive"
                      onClick={() => deleteMutation.mutate(profile.id)}
                      disabled={deleteMutation.isPending}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Add New Profile */}
        {availableCategories.length > 0 && (
          <div className="border-t pt-4 space-y-3">
            <p className="text-sm font-medium">Add Category</p>
            <div className="grid grid-cols-3 gap-2">
              <Select value={selectedCategory} onValueChange={setSelectedCategory}>
                <SelectTrigger className="col-span-2 h-8 text-xs">
                  <SelectValue placeholder="Select category" />
                </SelectTrigger>
                <SelectContent>
                  {availableCategories.map(c => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                type="number"
                min="0"
                max="100"
                step="0.01"
                placeholder="%"
                value={percentage}
                onChange={e => setPercentage(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
            <Button
              size="sm"
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending || !selectedCategory || !percentage}
              className="w-full h-8 text-xs"
            >
              <Plus className="w-3 h-3 mr-1" />
              Add Profile
            </Button>
            {totalPercentage > 0 && totalPercentage < 100 && (
              <p className="text-xs text-muted-foreground">
                Remaining: {100 - totalPercentage}%
              </p>
            )}
          </div>
        )}

        {availableCategories.length === 0 && isValid && (
          <div className="flex items-center gap-2 p-3 bg-green-50 border border-green-200 rounded-lg">
            <CheckCircle2 className="w-4 h-4 text-green-600" />
            <p className="text-xs text-green-700">All categories configured with valid allocation</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}