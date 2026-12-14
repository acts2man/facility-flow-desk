import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { UtensilsCrossed, FileText } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import EmptyState from "@/components/EmptyState";
import StorageLink from "@/components/ui/StorageLink";

function MealRow({ meal }) {
  return (
    <div className="flex items-start justify-between py-3 border-b border-border last:border-0 gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium">{meal.task_type.replace("Meal Plan: ", "")}</p>
        <p className="text-xs text-muted-foreground">Updated: {format(new Date(meal.updated_date), "MMM d, yyyy")}</p>
        {meal.attachments?.length > 0 && (
          <div className="flex gap-1 mt-2 flex-wrap">
            {meal.attachments.map((att, i) => (
              <StorageLink key={i} value={att} target="_blank" rel="noopener noreferrer" className="text-xs text-primary hover:underline flex items-center gap-1">
                <FileText className="w-3 h-3" /> Menu
              </StorageLink>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function MealsTab({ careHome }) {
  const { data: meals = [], isLoading } = useQuery({
    queryKey: ["meals", careHome?.id],
    queryFn: () =>
      base44.entities.ComplianceTask.filter(
        { care_home_id: careHome.id },
        "-updated_date",
        500
      ).then(t => t.filter(x => x.task_type?.startsWith("Meal Plan:"))),
    enabled: !!careHome?.id,
  });

  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3">
        <Card>
          <CardContent className="p-3 text-center">
            <p className="text-2xl font-bold text-amber-600">{meals.length}</p>
            <p className="text-xs text-muted-foreground">Total Menus</p>
          </CardContent>
        </Card>
      </div>

      {meals.length === 0 ? (
        <EmptyState icon={UtensilsCrossed} title="No meals & diets" description="No meals & diet menus have been added." />
      ) : (
        <Card>
          <CardContent className="p-4">
            {meals.map(m => (
              <MealRow key={m.id} meal={m} />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}