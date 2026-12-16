import React from "react";
import { Card, CardContent } from "@/components/ui/card";

/** Read-only SOP section. The procedure text is added later; nothing here is editable. */
export default function SopTab() {
  return (
    <Card data-testid="sop-tab">
      <CardContent className="p-6">
        <h2 className="text-lg font-semibold mb-2">Standard operating procedure</h2>
        <p className="text-sm text-muted-foreground">Nothing has been added here yet.</p>
      </CardContent>
    </Card>
  );
}
