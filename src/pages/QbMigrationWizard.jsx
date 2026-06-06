/**
 * QbMigrationWizard
 * Multi-tab QuickBooks → CRM migration import wizard.
 * Access: admin, owner, accounting_admin roles only.
 *
 * Steps:
 *  0 — Import type selection (QB Migration vs standard CSV)
 *  1 — Upload & parse .xlsx
 *  2 — Pre-import validation
 *  3 — Run import
 *  4 — Post-import summary
 */
import React, { useState } from "react";
import { useAuth } from "@/lib/AuthContext";
import { Navigate } from "react-router-dom";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import QbFileUploadStep from "@/components/qb/QbFileUploadStep";
import QbValidationStep from "@/components/qb/QbValidationStep";
import QbImportStep from "@/components/qb/QbImportStep";
import QbSummaryStep from "@/components/qb/QbSummaryStep";
import { Database } from "lucide-react";

const STEP_LABELS = ["Upload File", "Validation", "Import", "Summary"];

function StepBar({ current }) {
  return (
    <div className="flex items-center gap-2 mb-6 flex-wrap">
      {STEP_LABELS.map((label, i) => (
        <React.Fragment key={label}>
          <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
            i === current ? "bg-primary text-primary-foreground"
            : i < current ? "bg-emerald-100 text-emerald-700"
            : "bg-muted text-muted-foreground"
          }`}>
            <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold ${
              i === current ? "bg-white/20" : ""
            }`}>
              {i < current ? "✓" : i + 1}
            </span>
            {label}
          </div>
          {i < STEP_LABELS.length - 1 && <span className="text-muted-foreground text-xs">→</span>}
        </React.Fragment>
      ))}
    </div>
  );
}

export default function QbMigrationWizard() {
  const { user } = useAuth();
  const [step, setStep] = useState(0);
  const [parsedData, setParsedData] = useState(null); // { tabs, filename }
  const [importResult, setImportResult] = useState(null); // { batchId, summary, errors, isPilot }

  // Permission check
  const ALLOWED_ROLES = ["admin", "owner", "accounting_admin"];
  if (user && !ALLOWED_ROLES.includes(user.role)) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3 text-center">
        <Database className="w-10 h-10 text-muted-foreground" />
        <p className="text-lg font-semibold">Access Restricted</p>
        <p className="text-sm text-muted-foreground max-w-sm">
          The QuickBooks Migration Wizard is available to admin users only. Contact your administrator.
        </p>
      </div>
    );
  }

  const handleParsed = (data) => {
    setParsedData(data);
    setStep(1);
  };

  const handleImportComplete = (result) => {
    setImportResult(result);
    setStep(3);
  };

  const handleReset = () => {
    setStep(0);
    setParsedData(null);
    setImportResult(null);
  };

  return (
    <div className="max-w-4xl mx-auto py-6 space-y-4">
      <PageHeader
        title="QuickBooks Migration Import"
        description="Import the SAC_Resident_Import_Template.xlsx — multi-tab bulk migration from QuickBooks"
      />

      <StepBar current={step} />

      <Card>
        <CardContent className="pt-6">
          {step === 0 && (
            <QbFileUploadStep onParsed={handleParsed} />
          )}

          {step === 1 && parsedData && (
            <QbValidationStep
              tabs={parsedData.tabs}
              filename={parsedData.filename}
              onBack={() => setStep(0)}
              onProceed={() => setStep(2)}
            />
          )}

          {step === 2 && parsedData && (
            <QbImportStep
              tabs={parsedData.tabs}
              filename={parsedData.filename}
              onBack={() => setStep(1)}
              onComplete={handleImportComplete}
            />
          )}

          {step === 3 && importResult && (
            <QbSummaryStep
              batchId={importResult.batchId}
              summary={importResult.summary}
              errors={importResult.errors}
              isPilot={importResult.isPilot}
              onNewImport={handleReset}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}