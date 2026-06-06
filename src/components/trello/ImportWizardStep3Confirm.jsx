/**
 * Step 3 — Confirm Import Plan
 * Shows a summary of exactly what will be created/updated before committing.
 */
import React from "react";
import { CheckCircle2, PlusCircle, RefreshCw, FileText, Image, AlertTriangle, Building2, Users, UserCog } from "lucide-react";

function PlanSection({ title, icon: Icon, color, items }) {
  if (!items.length) return null;
  return (
    <div className="mb-6">
      <div className={`flex items-center gap-2 mb-3 text-sm font-semibold ${color}`}>
        <Icon className="w-4 h-4" />
        {title} ({items.length})
      </div>
      <div className="space-y-1.5">
        {items.map((item, i) => (
          <div key={i} className="flex items-start gap-2 p-2.5 bg-muted/30 rounded-md">
            {item.action === "create"
              ? <PlusCircle className="w-3.5 h-3.5 text-emerald-600 mt-0.5 shrink-0" />
              : <RefreshCw className="w-3.5 h-3.5 text-blue-500 mt-0.5 shrink-0" />
            }
            <div className="text-xs">
              <span className="font-medium text-foreground">{item.action === "create" ? "Create" : "Update"}: </span>
              <span className="text-foreground">{item.label}</span>
              {item.details && <p className="text-muted-foreground mt-0.5">{item.details}</p>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function ImportWizardStep3Confirm({
  importPlan,
  onBack,
  onCommit,
  importing,
}) {
  const { residents, staff, facilityItems, attachments } = importPlan;

  const totalActions = residents.length + staff.length + facilityItems.length;
  const totalFiles = attachments.total;

  return (
    <div>
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-foreground mb-1">Step 3: Confirm Import Plan</h2>
        <p className="text-sm text-muted-foreground">
          Review the complete import plan below. Click "Commit Import" to write all changes to the CRM.
        </p>
      </div>

      {/* Summary bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        {[
          { label: "Total Actions", value: totalActions, color: "text-primary" },
          { label: "Residents", value: residents.length, color: "text-blue-600" },
          { label: "Staff", value: staff.length, color: "text-purple-600" },
          { label: "Facility Items", value: facilityItems.length, color: "text-orange-600" },
        ].map(s => (
          <div key={s.label} className="border border-border rounded-lg p-3 text-center">
            <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{s.label}</p>
          </div>
        ))}
      </div>

      {attachments.total > 0 && (
        <div className="mb-6 p-3 bg-blue-50 border border-blue-200 rounded-lg">
          <p className="text-xs font-semibold text-blue-800 mb-1">📎 Attachments: {attachments.total} total</p>
          <p className="text-xs text-blue-700">
            {attachments.images} images (incl. {attachments.profilePhotos} profile photos) · {attachments.docs} documents · {attachments.other} other files
          </p>
          <p className="text-xs text-blue-600 mt-1">⚠ Trello attachment URLs are linked by reference. Files will be accessible via their original Trello URLs.</p>
        </div>
      )}

      <PlanSection
        title="Residents"
        icon={Users}
        color="text-blue-700"
        items={residents}
      />
      <PlanSection
        title="Caregivers / Staff"
        icon={UserCog}
        color="text-purple-700"
        items={staff}
      />
      <PlanSection
        title="Facility Records (Tasks, Incidents, Compliance, Docs)"
        icon={Building2}
        color="text-orange-700"
        items={facilityItems}
      />

      {totalActions === 0 && (
        <div className="text-center py-12 text-muted-foreground">
          <AlertTriangle className="w-8 h-8 mx-auto mb-2" />
          <p className="text-sm">No import actions generated. Go back and review card classifications.</p>
        </div>
      )}

      <div className="flex justify-between mt-8 pt-6 border-t border-border">
        <button
          onClick={onBack}
          disabled={importing}
          className="px-5 py-2 border border-border rounded-md text-sm hover:bg-accent transition-colors disabled:opacity-50"
        >
          ← Back
        </button>
        <button
          onClick={onCommit}
          disabled={importing || totalActions === 0}
          className="px-8 py-2.5 bg-primary text-primary-foreground rounded-md text-sm font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50 flex items-center gap-2"
        >
          {importing ? (
            <>
              <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              Importing...
            </>
          ) : (
            <>
              <CheckCircle2 className="w-4 h-4" />
              Commit Import
            </>
          )}
        </button>
      </div>
    </div>
  );
}