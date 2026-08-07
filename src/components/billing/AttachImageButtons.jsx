import React, { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Camera, Paperclip, Loader2 } from "lucide-react";

/**
 * AttachImageButtons — the shared "Take Photo" / "Choose File" pair behind every
 * check-image / receipt attach control (PNI deposits and payment posting), so the
 * two dialogs behave identically.
 *
 * TWO affordances, never one, and never user-agent sniffed:
 *
 *   • Take Photo  → a file input carrying `capture="environment"`. On a phone
 *     this opens the REAR camera straight away instead of the photo library.
 *     Desktop browsers ignore `capture` entirely and fall back to the ordinary
 *     file picker — a harmless duplicate of Choose File, which is exactly why the
 *     button is always rendered rather than hidden behind a UA test (UA sniffing
 *     is wrong on tablets, hybrids, and any desktop with a webcam).
 *
 *   • Choose File → a plain file input, `multiple` when the caller allows it, and
 *     the only one that accepts PDFs (a PDF can't come out of a camera).
 *
 * Both inputs clear `value` after every change so re-picking the SAME file fires
 * `change` again — without that, retaking a photo you just removed does nothing.
 *
 * The component is purely the picker: uploading, previewing and the column the
 * resulting URL is written to all stay with the caller.
 *
 * Props:
 *   onFiles(FileList)  — required; fired with the raw FileList on every pick.
 *   multiple           — allow multi-select on the Choose File input (default false).
 *   accept             — accept string for Choose File (default images + PDF).
 *                        Take Photo is always "image/*".
 *   disabled, busy     — busy collapses the pair into one spinner button.
 */
export default function AttachImageButtons({
  onFiles,
  multiple = false,
  accept = "image/*,.pdf",
  disabled = false,
  busy = false,
  busyLabel = "Uploading...",
  takePhotoLabel = "Take Photo",
  chooseFileLabel = "Choose File",
  className = "",
}) {
  const cameraRef = useRef(null);
  const fileRef = useRef(null);

  const handleChange = (e) => {
    const files = e.target.files;
    if (files && files.length) onFiles(files);
    // Reset so selecting the same file twice in a row still fires onChange.
    e.target.value = "";
  };

  if (busy) {
    return (
      <div className={`flex gap-2 ${className}`}>
        <Button type="button" variant="outline" size="sm" disabled className="flex-1 text-xs">
          <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
          {busyLabel}
        </Button>
      </div>
    );
  }

  return (
    <div className={`flex gap-2 ${className}`}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        className="flex-1 text-xs"
        onClick={() => cameraRef.current?.click()}
      >
        <Camera className="w-3.5 h-3.5 mr-1.5" />
        {takePhotoLabel}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        className="flex-1 text-xs"
        onClick={() => fileRef.current?.click()}
      >
        <Paperclip className="w-3.5 h-3.5 mr-1.5" />
        {chooseFileLabel}
      </Button>

      {/* Camera input. `capture="environment"` = rear camera on mobile; ignored
          (harmlessly) on desktop, which falls back to the file picker. */}
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleChange}
      />
      {/* Plain picker — the only path that accepts PDFs / multi-select. */}
      <input
        ref={fileRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={handleChange}
      />
    </div>
  );
}
