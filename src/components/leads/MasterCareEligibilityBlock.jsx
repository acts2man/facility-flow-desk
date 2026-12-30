import React, { useRef } from "react";
import { FileText, ImagePlus, Loader2, ShieldCheck, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import StorageLink from "@/components/ui/StorageLink";
import { useLeadDocuments } from "@/hooks/useLeadDocuments";
import { imagesFromClipboard } from "@/lib/clipboardImages";
import { formatPacificStamp } from "@/lib/mcLongTermTrackView";
import { ELIGIBILITY_PROOF_CHECKS, ELIGIBILITY_PROOF_DOC_TYPE, eligibilityProofDocs } from "@/lib/mcEligibilityProof";

// MasterCare Long-Term card - the Verify Anthem eligibility part: the Availity screenshot.
// At that stage it lists what the picture must show and takes the upload; once the track has
// moved on it shows the saved proof read-only. Each upload is a lead_document row, so it carries
// to the resident at conversion like every other lead document.
export default function MasterCareEligibilityBlock({ leadId, track }) {
  const { documents, uploadMutation, deleteMutation } = useLeadDocuments(leadId);
  const fileRef = useRef(null);
  const proofs = eligibilityProofDocs(documents);
  const atStep = track?.stage === "verify_eligibility";
  if (!atStep && proofs.length === 0) return null;

  const save = (file) => {
    if (!file || uploadMutation.isPending) return;
    uploadMutation.mutate({ file, document_type: ELIGIBILITY_PROOF_DOC_TYPE, document_name: file.name });
  };
  const onPick = (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    save(file);
  };
  // A screenshot copied to the clipboard (Snipping Tool, Print Screen) is saved the same way as an upload.
  const onPaste = (e) => {
    const images = imagesFromClipboard(e.clipboardData);
    if (!images.length) return;
    e.preventDefault();
    save(images[0]);
  };

  // Only while the track is still at this step: once it has moved on, the proof it relied on stays.
  const remove = (d) => {
    if (deleteMutation.isPending) return;
    if (window.confirm(`Delete ${d.document_name || "this screenshot"}?`)) deleteMutation.mutate(d.id);
  };

  return (
    <div className="space-y-2 rounded-lg border border-teal-200 bg-white px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-teal-900">
        <ShieldCheck className="h-3.5 w-3.5" />Anthem eligibility proof
      </p>

      {atStep && (
        <div className="text-sm text-foreground">
          <p>Check the person in Availity and upload a screenshot that shows:</p>
          <ul className="ml-5 list-disc text-sm text-muted-foreground">
            {ELIGIBILITY_PROOF_CHECKS.map((c) => <li key={c}>{c}</li>)}
          </ul>
        </div>
      )}

      {proofs.length > 0 ? (
        <ul className="space-y-1">
          {proofs.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-2 text-sm">
              <FileText className="h-4 w-4 text-muted-foreground" />
              <StorageLink value={d.file_url} className="font-medium text-teal-800 underline underline-offset-2">
                {d.document_name}
              </StorageLink>
              <span className="text-xs text-muted-foreground">
                uploaded {formatPacificStamp(d.uploaded_at) || ""}{d.uploaded_by ? ` by ${d.uploaded_by}` : ""}
              </span>
              {atStep && (
                <button
                  type="button"
                  aria-label={`Delete ${d.document_name || "screenshot"}`}
                  title="Delete this screenshot"
                  disabled={deleteMutation.isPending}
                  onClick={() => remove(d)}
                  className="ml-auto rounded p-1 text-muted-foreground hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm italic text-muted-foreground">No screenshot uploaded yet.</p>
      )}

      {atStep && (
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="button"
            tabIndex={0}
            aria-label="Paste Availity screenshot here"
            onPaste={onPaste}
            className="flex min-h-[40px] min-w-[220px] flex-1 items-center gap-2 rounded-md border-2 border-dashed border-teal-300 px-3 py-1.5 text-sm text-muted-foreground outline-none focus:border-teal-600 focus:bg-teal-50"
          >
            <ImagePlus className="h-4 w-4" />
            Click here, then press Ctrl+V to paste the screenshot
          </div>
          <input ref={fileRef} type="file" className="hidden" accept=".png,.jpg,.jpeg,.webp,.pdf" onChange={onPick} />
          <Button size="sm" variant="outline" disabled={uploadMutation.isPending} onClick={() => fileRef.current?.click()}>
            {uploadMutation.isPending
              ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              : <Upload className="mr-1.5 h-3.5 w-3.5" />}
            {proofs.length ? "Add another screenshot" : "Upload Availity screenshot"}
          </Button>
        </div>
      )}
    </div>
  );
}
