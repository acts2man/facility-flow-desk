import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { differenceInDays, format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { displayActor } from "@/lib/billingAudit";
import { CheckCircle2, XCircle, AlertTriangle, FileUp, ExternalLink, RefreshCw, Lock, Eye } from "lucide-react";
import { PIN_LENGTH, PIN_RE, pinDigits, PIN_WRONG_LENGTH_MESSAGE } from "@/lib/pinPolicy";
import { describePinError } from "@/lib/pinLockedDocsApi";
import { openStorageFile } from "@/lib/storageUrls";
import { useCanOpenStoredFile } from "@/hooks/useCanOpenStoredFile";

/**
 * Compute the auto-expiration for an EIN W-9: Jan 31 of the following
 * calendar year. A W-9 uploaded any time in 2026 → expires Jan 31 2027.
 * A W-9 uploaded in Jan 2027 → expires Jan 31 2028.
 */
function einExpirationFor(uploadedAt) {
  const d = uploadedAt instanceof Date ? uploadedAt : new Date(uploadedAt);
  return `${d.getFullYear() + 1}-01-31`;
}

function einStatus(w9_url, w9_expires_at) {
  if (!w9_url) {
    return { label: "Missing", color: "bg-amber-100 text-amber-700 border-amber-200", Icon: AlertTriangle };
  }
  if (!w9_expires_at) {
    return { label: "On File", color: "bg-emerald-100 text-emerald-700 border-emerald-200", Icon: CheckCircle2 };
  }
  const days = differenceInDays(parseISO(w9_expires_at), new Date());
  if (days < 0) return { label: "Expired", color: "bg-red-100 text-red-700 border-red-200", Icon: XCircle, days };
  return { label: "Active", color: "bg-emerald-100 text-emerald-700 border-emerald-200", Icon: CheckCircle2, days };
}

/**
 * W9StatusCard — upload / view / replace the W-9 PDF for a Vendor.
 * Mirrors src/components/compliance/LIC625Section.jsx's status card, but
 * stores state directly on the Vendor row (w9_url / w9_received_at /
 * w9_expires_at) instead of a separate audit-record entity.
 *
 * Two modes:
 *   - Edit mode (vendor.id present): upload writes Vendor.update + a
 *     VendorAuditLog row, opens the existing parent onUpdated callback.
 *   - Draft mode (no vendor.id): upload to Supabase immediately, then
 *     bubble {w9_url, w9_received_at, w9_expires_at} via onDraftUpload
 *     so the parent's create-form state holds it until "Create Vendor"
 *     fires. No DB write happens here. Orphaned file on cancel is
 *     accepted (no cleanup) per spec.
 *
 * EIN vendors get a status badge + auto-expiration (Jan 31 of following
 * year). SSN/ITIN vendors get a neutral on-file indicator with no
 * expiration concept.
 *
 * The W-9 "View" action is PIN-gated for ALL vendors (a sole-proprietor
 * W-9 contains a plaintext SSN — same sensitivity as the tax_id field
 * itself). Verification goes through the verifySSNPin Deno function;
 * successful W-9 views are NOT audited yet (FU-30).
 */
export default function W9StatusCard({ vendor, onUpdated, onDraftUpload }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isDraft = !vendor?.id;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);

  // PIN dialog state for View
  const [pinOpen, setPinOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [verifying, setVerifying] = useState(false);

  // A W-9 stored in billing-documents can only be opened by logins that may read that bucket.
  const canOpenW9 = useCanOpenStoredFile(vendor?.w9_url);
  const isEin = vendor?.tax_id_type === "ein";
  const status = isEin ? einStatus(vendor?.w9_url, vendor?.w9_expires_at) : null;

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Choose a PDF or image to upload.");
      setUploading(true);
      const isReplace = !!vendor?.w9_url;
      let file_url;
      try {
        const ext = (file.name || "file").split(".").pop();
        const idSeg = vendor?.id ? `${vendor.id}/` : "";
        const path = `vendor-w9/${idSeg}${Date.now()}-0.${ext}`;
        const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, file, { upsert: false });
        if (error) throw new Error(error.message);
        file_url = supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl;
      } finally {
        setUploading(false);
      }
      const today = new Date();
      // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
      const todayISO = today.toISOString().slice(0, 10);
      const patch = {
        w9_url: file_url,
        w9_received_at: todayISO,
        w9_expires_at: isEin ? einExpirationFor(today) : null,
      };

      if (isDraft) {
        // Draft mode — bubble to parent, no DB write, no audit (the parent
        // will write the creation-time audit row after the Vendor row exists).
        onDraftUpload?.(patch);
        return { ...vendor, ...patch };
      }

      await base44.entities.Vendor.update(vendor.id, patch);

      try {
        const me = await base44.auth.me().catch(() => null);
        await base44.entities.VendorAuditLog.create({
          vendor_id: vendor.id,
          change_type: "w9",
          old_value: JSON.stringify({
            w9_received_at: vendor.w9_received_at || "",
            w9_expires_at: vendor.w9_expires_at || "",
          }),
          new_value: JSON.stringify({
            w9_received_at: patch.w9_received_at,
            w9_expires_at: patch.w9_expires_at,
          }),
          changed_by: displayActor(me),
          changed_at: new Date().toISOString(),
          notes: isReplace ? "W-9 replaced" : "W-9 uploaded",
        });
      } catch (err) {
        console.warn("VendorAuditLog write failed (non-fatal):", err.message);
      }

      return { ...vendor, ...patch };
    },
    onSuccess: (updated) => {
      if (!isDraft) qc.invalidateQueries({ queryKey: ["vendors-all"] });
      setDialogOpen(false);
      setFile(null);
      toast({ title: vendor?.w9_url ? "W-9 replaced" : "W-9 uploaded" });
      onUpdated?.(updated);
    },
    onError: (err) => toast({ title: "Upload failed", description: err.message, variant: "destructive" }),
  });

  const openPinPrompt = () => {
    setPin("");
    setPinError("");
    setPinOpen(true);
  };

  const submitPin = async () => {
    if (!PIN_RE.test(pin)) {
      setPinError(PIN_WRONG_LENGTH_MESSAGE);
      return;
    }
    setVerifying(true);
    setPinError("");
    try {
      const res = await base44.functions.invoke("verifySSNPin", {
        pin,
        vendor_id: vendor?.id || undefined,
      });
      if (res?.data?.error) {
        setPinError(describePinError(res.data));
        return;
      }
      // PIN correct — open the W-9 in a new tab.
      // Signed at this moment if the bucket is private; while it is public this is the plain new-tab open it used to be.
      await openStorageFile(vendor.w9_url);
      setPinOpen(false);
      setPin("");
    } catch (err) {
      setPinError(err?.message || "Error");
    } finally {
      setVerifying(false);
    }
  };

  return (
    <Card className="bg-muted/30">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            W-9 Status
            {isEin && status && (() => {
              const Icon = status.Icon;
              return (
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${status.color}`}>
                  <Icon className="w-3.5 h-3.5" />
                  {status.label}
                </span>
              );
            })()}
            {!isEin && (
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${vendor?.w9_url ? "bg-slate-100 text-slate-700 border-slate-200" : "bg-amber-100 text-amber-700 border-amber-200"}`}>
                {vendor?.w9_url
                  ? (<><CheckCircle2 className="w-3.5 h-3.5" /> On file</>)
                  : (<><AlertTriangle className="w-3.5 h-3.5" /> Not on file</>)
                }
              </span>
            )}
          </CardTitle>
          <Button
            size="sm"
            variant="outline"
            className="text-emerald-700 border-emerald-300 hover:bg-emerald-50"
            onClick={() => { setFile(null); setDialogOpen(true); }}
          >
            {vendor?.w9_url
              ? (<><RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Replace</>)
              : (<><FileUp className="w-3.5 h-3.5 mr-1.5" /> Upload</>)
            }
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {!vendor?.w9_url ? (
          <p className="text-sm text-muted-foreground">
            No W-9 on file. {isEin
              ? "EIN vendors should renew annually — upload to start tracking expiration."
              : "Upload a signed W-9 to attach the document to this vendor."}
            {isDraft && " You can upload now; the document will attach when you click Create Vendor."}
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-3 flex-wrap text-sm">
              {vendor.w9_received_at && (
                <span className="text-muted-foreground">
                  Received: <span className="font-medium text-foreground">{format(parseISO(vendor.w9_received_at), "MMM d, yyyy")}</span>
                </span>
              )}
              {isEin && vendor.w9_expires_at && (
                <>
                  <span className="text-muted-foreground">·</span>
                  <span className="text-muted-foreground">
                    Expires: <span className="font-medium text-foreground">{format(parseISO(vendor.w9_expires_at), "MMM d, yyyy")}</span>
                  </span>
                  {status?.days !== undefined && (
                    <span className="text-xs text-muted-foreground">
                      ({status.days >= 0 ? `${status.days} days remaining` : `${Math.abs(status.days)} days overdue`})
                    </span>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center gap-2 p-2 bg-background rounded-md border">
              <FileUp className="w-4 h-4 text-muted-foreground shrink-0" />
              <span className="text-xs text-muted-foreground">
                W-9 document on file
                {isDraft && " (will save with the new vendor)"}
              </span>
              {canOpenW9 && (
                <button
                  type="button"
                  onClick={openPinPrompt}
                  className="ml-auto text-xs text-primary flex items-center gap-1 hover:underline"
                  title="PIN required — W-9 may contain a plaintext SSN"
                >
                  <Lock className="w-3 h-3" /> View <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        )}
      </CardContent>

      {/* Upload / Replace dialog */}
      <Dialog open={dialogOpen} onOpenChange={(v) => { setDialogOpen(v); if (!v) setFile(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{vendor?.w9_url ? "Replace W-9" : "Upload W-9"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Upload the signed W-9 (PDF or image).
              {isEin && " Expiration will be set automatically to January 31 of next year."}
              {isDraft && " The document attaches when you click Create Vendor."}
            </p>
            <div>
              <Label>W-9 Document *</Label>
              <Input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                className="mt-1"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
              />
              {file && <p className="text-xs text-muted-foreground mt-1">{file.name}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={uploadMutation.isPending}>
              Cancel
            </Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              onClick={() => uploadMutation.mutate()}
              disabled={!file || uploadMutation.isPending || uploading}
            >
              {uploadMutation.isPending || uploading ? "Uploading…" : (vendor?.w9_url ? "Confirm Replace" : "Confirm Upload")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* PIN dialog for View */}
      <Dialog open={pinOpen} onOpenChange={(v) => { if (!v) { setPinOpen(false); setPin(""); setPinError(""); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock className="w-4 h-4" />
              Enter Your {PIN_LENGTH}-Digit PIN
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              The W-9 may contain a plaintext SSN. Enter your PIN to view the document.
            </p>
            <Input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={PIN_LENGTH}
              value={pin}
              onChange={(e) => setPin(pinDigits(e.target.value))}
              onKeyDown={(e) => e.key === "Enter" && submitPin()}
              className="font-mono text-center text-lg tracking-widest"
              autoFocus
            />
            {pinError && <p className="text-sm text-destructive">{pinError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setPinOpen(false); setPin(""); setPinError(""); }}>
              Cancel
            </Button>
            <Button onClick={submitPin} disabled={verifying || pin.length !== PIN_LENGTH}>
              {verifying ? "Verifying…" : (<><Eye className="w-3.5 h-3.5 mr-1.5" /> View W-9</>)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
