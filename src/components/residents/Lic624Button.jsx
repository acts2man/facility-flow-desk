import React, { useState } from "react";
import { FileDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";

// One click from a saved incident report to the state's LIC 624 PDF, filled from the CRM. Read-only; sends nothing.
// The builder is loaded on click so the PDF library stays out of the page's first load.
export default function Lic624Button({ incident }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const { downloadLic624ForIncident } = await import("@/lib/lic624Api");
      await downloadLic624ForIncident(incident);
    } catch (e) {
      toast({ title: "Could not make the LIC 624", description: e?.message || String(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={go}>
      <FileDown className="w-3.5 h-3.5 mr-1" />{busy ? "Making..." : "LIC 624 (PDF)"}
    </Button>
  );
}
