// A short, read-only "Missing documents" list for one resident or one staff member.
// It draws NOTHING while the switch is off, while it is loading, when the person is not missing anything, and when the
// database refuses or errors (a refusal is the database saying "not your list"). It never retries.
import React from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { fetchDocumentRequirementsEnabled, fetchMissingDocuments } from "@/lib/documentRequirements";

export default function MissingDocumentsList({ kind, id }) {
  const enabledQ = useQuery({
    queryKey: ["document-requirements-enabled"],
    queryFn: fetchDocumentRequirementsEnabled,
    enabled: !!id,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
  const enabled = enabledQ.data === true;

  const listQ = useQuery({
    queryKey: ["missing-documents", kind, id],
    queryFn: () => fetchMissingDocuments(kind, id),
    enabled: !!id && enabled,
    retry: false,
  });

  if (!enabled || listQ.isError || !Array.isArray(listQ.data) || listQ.data.length === 0) return null;

  return (
    <div
      className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
      data-testid="missing-documents-list"
    >
      <div className="flex items-center gap-2 font-medium">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        Missing documents ({listQ.data.length})
      </div>
      <ul className="mt-1 list-disc pl-6">
        {listQ.data.map((d) => (
          <li key={d.docType}>{d.label}</li>
        ))}
      </ul>
    </div>
  );
}
