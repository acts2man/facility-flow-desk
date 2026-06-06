import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Download, Loader2 } from "lucide-react";

async function fetchAll(entity, sort = "-created_date", pageSize = 500) {
  let all = [];
  let skip = 0;
  while (true) {
    const page = await base44.entities[entity].list(sort, pageSize, skip);
    all = all.concat(page);
    if (page.length < pageSize) break;
    skip += pageSize;
  }
  return all;
}

function downloadJson(payload, filename) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function ExportCard({ title, filename, entityFetchers, shapeKeys }) {
  const [loading, setLoading] = useState(false);
  const [counts, setCounts] = useState(null);
  const [error, setError] = useState(null);

  const handleExport = async () => {
    setLoading(true);
    setError(null);
    try {
      const results = await Promise.all(entityFetchers.map((fn) => fn()));
      const payload = {};
      const countMap = {};
      shapeKeys.forEach((key, i) => {
        payload[key] = results[i];
        countMap[key] = results[i].length;
      });
      setCounts(countMap);
      downloadJson(payload, filename);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-card border rounded-xl p-6 shadow space-y-4">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground mt-0.5">
          Downloads <code className="bg-muted px-1 rounded text-xs">{filename}</code>
        </p>
      </div>
      <Button onClick={handleExport} disabled={loading} className="w-full gap-2">
        {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
        {loading ? "Fetching data…" : `Download ${filename}`}
      </Button>
      {counts && (
        <div className="bg-muted rounded-lg p-3 text-sm space-y-1">
          <p className="font-semibold text-xs text-muted-foreground uppercase tracking-wide mb-2">Record counts</p>
          {Object.entries(counts).map(([key, val]) => (
            <div key={key} className="flex justify-between">
              <span className="text-muted-foreground">{key}</span>
              <span className="font-medium">{val}</span>
            </div>
          ))}
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

export default function ExportDownload() {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-8">
      <div className="max-w-lg w-full space-y-6">
        <h1 className="text-xl font-semibold text-center">SSC Data Exports</h1>

        <ExportCard
          title="Core Export — Residents, Rooms, Beds, Assignments, Billing Profiles, Hold Events"
          filename="SSC_CORE_EXPORT.json"
          shapeKeys={["residents", "rooms", "beds", "assignments", "billing_profiles", "hold_events"]}
          entityFetchers={[
            () => fetchAll("Resident"),
            () => fetchAll("Room"),
            () => fetchAll("Bed"),
            () => fetchAll("Assignment"),
            () => fetchAll("BillingProfile"),
            () => fetchAll("ResidentHoldEvent"),
          ]}
        />

        <ExportCard
          title="Invoices & Payments Export — AccountingInvoice + AccountingPayment"
          filename="SSC_INVOICES_PAYMENTS.json"
          shapeKeys={["invoices", "payments"]}
          entityFetchers={[
            () => fetchAll("AccountingInvoice"),
            () => fetchAll("AccountingPayment"),
          ]}
        />
      </div>
    </div>
  );
}