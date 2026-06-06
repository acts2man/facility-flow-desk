import React from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";

/**
 * Advisory "similar name already exists" banner, shared by the Staff and Vendor
 * create forms. Non-blocking by design — Save stays enabled; this is just a
 * heads-up so a likely duplicate isn't created by accident.
 *
 * @param {Array} matches - output of findSimilarNames (each { record, name, tier, reason }).
 * @param {string} entityLabel - "Staff member" / "Vendor".
 * @param {(record:any)=>void} onView - open the existing record non-destructively.
 */
export default function SimilarNameWarning({ matches, entityLabel, onView }) {
  if (!matches || matches.length === 0) return null;
  const hasExact = matches.some(m => m.tier === "exact");

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
        <div className="text-sm text-amber-900">
          {hasExact
            ? `A ${entityLabel} with this name already exists.`
            : `This name looks similar to an existing ${entityLabel}.`}
          <span className="block text-xs text-amber-700 mt-0.5">
            Same person? You can still proceed — this is only a heads-up.
          </span>
        </div>
      </div>
      <ul className="space-y-1 pl-6">
        {matches.map(m => (
          <li key={m.record.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="text-amber-900 font-medium truncate">
              {m.name}
              {m.tier === "exact" && <span className="ml-1.5 text-xs font-normal text-amber-700">(exact match)</span>}
            </span>
            {onView && (
              <button
                type="button"
                onClick={() => onView(m.record)}
                className="inline-flex items-center gap-1 text-xs text-amber-800 hover:underline shrink-0"
              >
                <ExternalLink className="w-3 h-3" /> View existing
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
