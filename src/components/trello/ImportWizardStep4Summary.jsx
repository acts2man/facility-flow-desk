/**
 * Step 4 — Import Summary
 * Shows the final results after import is committed.
 */
import React from "react";
import { CheckCircle2, XCircle, Users, UserCog, Building2, FileText, Image, AlertTriangle } from "lucide-react";
import { Link } from "react-router-dom";

function ResultRow({ icon: Icon, color, label, value }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-border last:border-0">
      <div className={`flex items-center gap-2 text-sm ${color}`}>
        <Icon className="w-4 h-4" />
        {label}
      </div>
      <span className="text-sm font-bold text-foreground">{value}</span>
    </div>
  );
}

export default function ImportWizardStep4Summary({ summary, onReset, onBackfill }) {
  const { residents, staff, facility, files, unmapped } = summary;
  const allGood = unmapped.length === 0;

  return (
    <div>
      <div className="mb-6 flex items-center gap-3">
        <div className={`p-3 rounded-full ${allGood ? "bg-emerald-100" : "bg-amber-100"}`}>
          {allGood
            ? <CheckCircle2 className="w-6 h-6 text-emerald-600" />
            : <AlertTriangle className="w-6 h-6 text-amber-600" />
          }
        </div>
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            {allGood ? "Import Complete!" : "Import Complete (with warnings)"}
          </h2>
          <p className="text-sm text-muted-foreground">All selected data has been written to the CRM.</p>
        </div>
      </div>

      {/* Residents */}
      <div className="border border-border rounded-lg p-4 mb-4">
        <h3 className="text-sm font-semibold text-blue-700 flex items-center gap-2 mb-3">
          <Users className="w-4 h-4" /> Residents
        </h3>
        <ResultRow icon={CheckCircle2} color="text-emerald-600" label="Matched to existing" value={residents.matched} />
        <ResultRow icon={CheckCircle2} color="text-blue-600" label="Created new" value={residents.created} />
        <ResultRow icon={CheckCircle2} color="text-muted-foreground" label="Updated" value={residents.updated} />
        <ResultRow icon={Image} color="text-blue-500" label="Profile photos set" value={residents.profilePhotos} />
        <ResultRow icon={FileText} color="text-orange-500" label="Documents linked" value={residents.documents} />
      </div>

      {/* Staff */}
      <div className="border border-border rounded-lg p-4 mb-4">
        <h3 className="text-sm font-semibold text-purple-700 flex items-center gap-2 mb-3">
          <UserCog className="w-4 h-4" /> Caregivers / Staff
        </h3>
        <ResultRow icon={CheckCircle2} color="text-emerald-600" label="Matched to existing" value={staff.matched} />
        <ResultRow icon={CheckCircle2} color="text-blue-600" label="Created new" value={staff.created} />
        <ResultRow icon={Image} color="text-purple-500" label="Profile photos set" value={staff.profilePhotos} />
        <ResultRow icon={FileText} color="text-orange-500" label="Documents linked" value={staff.documents} />
      </div>

      {/* Facility */}
      <div className="border border-border rounded-lg p-4 mb-4">
        <h3 className="text-sm font-semibold text-orange-700 flex items-center gap-2 mb-3">
          <Building2 className="w-4 h-4" /> Facility — Abounding Peace Elderly Care
        </h3>
        <ResultRow icon={CheckCircle2} color="text-muted-foreground" label="Tasks added" value={facility.tasks} />
        <ResultRow icon={CheckCircle2} color="text-muted-foreground" label="Incidents added" value={facility.incidents} />
        <ResultRow icon={CheckCircle2} color="text-muted-foreground" label="Compliance records added" value={facility.compliance} />
        <ResultRow icon={CheckCircle2} color="text-muted-foreground" label="Maintenance items" value={facility.maintenance} />
        <ResultRow icon={FileText} color="text-muted-foreground" label="Facility documents" value={facility.documents} />
      </div>

      {/* Files */}
      <div className="border border-border rounded-lg p-4 mb-4">
        <h3 className="text-sm font-semibold text-gray-700 flex items-center gap-2 mb-3">
          <FileText className="w-4 h-4" /> Attachments
        </h3>
        <ResultRow icon={CheckCircle2} color="text-muted-foreground" label="Total processed" value={files.total} />
        <ResultRow icon={Image} color="text-blue-500" label="Images" value={files.images} />
        <ResultRow icon={FileText} color="text-orange-500" label="Documents" value={files.docs} />
        <ResultRow icon={CheckCircle2} color="text-emerald-600" label="Successfully linked" value={files.linked} />
        {files.failed > 0 && (
          <ResultRow icon={XCircle} color="text-red-600" label="Failed / unlinked" value={files.failed} />
        )}
      </div>

      {/* Unmapped items */}
      {unmapped.length > 0 && (
        <div className="border border-amber-200 bg-amber-50 rounded-lg p-4 mb-6">
          <h3 className="text-sm font-semibold text-amber-800 flex items-center gap-2 mb-3">
            <AlertTriangle className="w-4 h-4" /> Items that could not be fully mapped ({unmapped.length})
          </h3>
          <div className="space-y-1 max-h-48 overflow-y-auto">
            {unmapped.map((item, i) => (
              <div key={i} className="text-xs text-amber-700 flex items-start gap-2">
                <span className="shrink-0">•</span>
                <span><strong>{item.name}</strong>: {item.reason}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {onBackfill && (
        <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded-lg">
          <p className="text-xs text-amber-800 font-semibold mb-1">Already ran a previous import?</p>
          <p className="text-xs text-amber-700 mb-2">Click below to fix any residents/staff that were imported before care home linking was added.</p>
          <button
            onClick={onBackfill}
            className="px-4 py-2 bg-amber-600 text-white rounded-md text-xs font-medium hover:bg-amber-700 transition-colors"
          >
            Fix Existing Links (Backfill)
          </button>
        </div>
      )}

      <div className="flex gap-3 mt-6">
        <Link
          to="/care-home"
          className="flex-1 text-center px-4 py-2.5 bg-primary text-primary-foreground rounded-md text-sm font-medium hover:bg-primary/90 transition-colors"
        >
          View Care Home
        </Link>
        <Link
          to="/residents"
          className="flex-1 text-center px-4 py-2.5 border border-border rounded-md text-sm hover:bg-accent transition-colors"
        >
          View Residents
        </Link>
        <button
          onClick={onReset}
          className="px-4 py-2.5 border border-border rounded-md text-sm hover:bg-accent transition-colors"
        >
          New Import
        </button>
      </div>
    </div>
  );
}