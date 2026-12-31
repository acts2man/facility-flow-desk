// The admission forms already generated for a resident or a lead. They are kept here (public.generated_form), not in
// Documents: view, download, regenerate or send for signature from this tab only. Only a signed copy is filed in Documents.
import React from "react";
import { useQuery } from "@tanstack/react-query";
import PacketDownloadButtons from "@/components/documents/PacketDownloadButtons";
import { listGeneratedForms } from "@/lib/esignApi";

export const generatedFormsKey = (kind, id) => ["generated-forms", kind, id];

export default function GeneratedFormsOnFile({ residentId, leadId, labels, name, signDefaults }) {
  const kind = residentId ? "resident" : "lead";
  const id = residentId || leadId;
  const { data } = useQuery({
    queryKey: generatedFormsKey(kind, id),
    queryFn: () => listGeneratedForms({ residentId, leadId }),
    enabled: !!id,
  });
  if (!data || data.length === 0) return null;
  return (
    <div className="mt-4 rounded-md border bg-white p-3">
      <p className="text-sm font-medium text-gray-800">Already generated for {name || "this person"}</p>
      <ul className="mt-1 text-xs text-gray-600 space-y-0.5">
        {data.map((f) => (
          <li key={f.id}>{labels?.[f.form] || f.label} - {new Date(f.created_at).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" })}</li>
        ))}
      </ul>
      <div className="mt-2">
        <PacketDownloadButtons results={data} labels={labels} name={name} source={kind} signDefaults={signDefaults} ownerId={id} />
      </div>
      <p className="mt-2 text-xs text-gray-500">These are kept here only. Generating a form again replaces its copy. Signed copies are filed in Documents.</p>
    </div>
  );
}
