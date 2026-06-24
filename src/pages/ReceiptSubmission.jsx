import React, { useState, useEffect, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { Camera, FileImage, X, Loader2, CheckCircle2, AlertCircle } from "lucide-react";
import { format } from "date-fns";

export default function ReceiptSubmission() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  const [selectedFacility, setSelectedFacility] = useState("");
  const [selectedGLCode, setSelectedGLCode] = useState("");
  const [notes, setNotes] = useState("");
  const [receipt, setReceipt] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // Fetch receipt pending record by token
  const { data: receiptRecord, isLoading, error } = useQuery({
    queryKey: ["receipt-pending", token],
    queryFn: () => base44.entities.ReceiptPending.filter({ submission_token: token }).then(r => r[0]),
    enabled: !!token,
    retry: false,
  });

  // Fetch cardholder details
  const { data: cardholder } = useQuery({
    queryKey: ["cardholder", receiptRecord?.cardholder_id],
    queryFn: () => receiptRecord ? base44.entities.CardHolder.filter({ id: receiptRecord.cardholder_id }).then(r => r[0]) : null,
    enabled: !!receiptRecord?.cardholder_id,
  });

  // Fetch facilities for dropdown
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", receiptRecord?.llc_id],
    queryFn: () => receiptRecord ? base44.entities.Facility.filter({ llc_id: receiptRecord.llc_id }) : Promise.resolve([]),
    enabled: !!receiptRecord?.llc_id,
  });

  // Fetch COA codes. expense_category is GLOBAL (shared across all LLCs — no
  // llc_id column); load all active codes in account-number order.
  const { data: coaCodes = [] } = useQuery({
    queryKey: ["coa-codes", "all-active"],
    queryFn: () => base44.entities.ChartOfAccounts.filter({ active: true }, "code", 1000),
    enabled: !!receiptRecord,
  });

  // Auto-populate facility if only one available
  useEffect(() => {
    if (cardholder?.facility_ids?.length === 1 && !selectedFacility) {
      setSelectedFacility(cardholder.facility_ids[0]);
    }
  }, [cardholder]);

  const addReceipt = (files) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
    setReceipt({ file, preview });
  };

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!selectedGLCode) throw new Error("GL Code is required");
      if (!receipt) throw new Error("Receipt is required");

      // Upload receipt to Supabase storage
      const ext = (receipt.file?.name || "file").split(".").pop();
      const receiptPath = `receipts/${receiptRecord.id}/${Date.now()}-0.${ext}`;
      const { error: uploadError } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(receiptPath, receipt.file, { upsert: false });
      if (uploadError) throw new Error(uploadError.message);
      const uploadRes = { file_url: supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(receiptPath).data.publicUrl };
      
      // Update ReceiptPending record
      await base44.entities.ReceiptPending.update(receiptRecord.id, {
        receipt_url: uploadRes.file_url,
        gl_code_selected: selectedGLCode,
        facility_id: selectedFacility || receiptRecord.facility_id,
        notes_from_cardholder: notes || null,
        status: "submitted",
        submitted_at: new Date().toISOString(),
      });

      return true;
    },
    onSuccess: () => {
      toast({ title: "Receipt submitted!", description: "Your receipt has been received and will be reviewed shortly." });
      setTimeout(() => navigate("/"), 2000);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  if (error || !receiptRecord) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="max-w-md w-full">
          <CardContent className="pt-6 text-center">
            <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-3" />
            <h3 className="font-semibold mb-2">Link Expired or Invalid</h3>
            <p className="text-muted-foreground text-sm mb-4">
              This receipt submission link is no longer valid. Please contact your accounting manager for a new link.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const isOverdue = new Date() > new Date(receiptRecord.due_date);

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-50 p-4 flex flex-col">
      <div className="flex-1 flex items-center justify-center">
        <Card className="max-w-lg w-full">
          <CardHeader className="bg-gradient-to-r from-blue-500 to-indigo-500 text-white rounded-t-lg">
            <CardTitle className="text-2xl">Submit Your Receipt</CardTitle>
          </CardHeader>

          <CardContent className="pt-6 space-y-6">
            {/* Charge Details */}
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <h4 className="font-semibold text-sm mb-3">Charge Details</h4>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Amount:</span>
                  <span className="font-semibold">${receiptRecord.amount.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Vendor:</span>
                  <span className="font-semibold">{receiptRecord.vendor_name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Date:</span>
                  <span className="font-semibold">{format(new Date(receiptRecord.transaction_date), "MMM d, yyyy")}</span>
                </div>
                {isOverdue && (
                  <div className="mt-3 p-2 bg-red-100 border border-red-300 rounded flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
                    <span className="text-xs text-red-700 font-semibold">Due: {format(new Date(receiptRecord.due_date), "PPp")}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Receipt Upload */}
            <div>
              <Label className="mb-3 block">Receipt Photo/Document *</Label>
              <div className="space-y-3">
                {!receipt ? (
                  <div className="space-y-2">
                    <Button
                      variant="outline"
                      className="w-full h-24 border-2 border-dashed flex flex-col items-center justify-center gap-2"
                      onClick={() => cameraInputRef.current?.click()}
                    >
                      <Camera className="w-6 h-6 text-primary" />
                      <span className="text-sm font-medium">Take Photo</span>
                    </Button>
                    <Button
                      variant="outline"
                      className="w-full h-12"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <FileImage className="w-4 h-4 mr-2" />
                      Upload Image/PDF
                    </Button>
                  </div>
                ) : (
                  <div className="relative">
                    {receipt.preview ? (
                      <img src={receipt.preview} alt="receipt" className="w-full h-48 object-cover rounded-lg border" />
                    ) : (
                      <div className="w-full h-48 bg-muted rounded-lg border flex items-center justify-center">
                        <FileImage className="w-8 h-8 text-muted-foreground" />
                      </div>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="absolute top-2 right-2 bg-red-500 hover:bg-red-600 text-white rounded-full"
                      onClick={() => setReceipt(null)}
                    >
                      <X className="w-4 h-4" />
                    </Button>
                    <p className="text-xs text-muted-foreground mt-2">{receipt.file.name}</p>
                  </div>
                )}
              </div>
              <input ref={cameraInputRef} type="file" accept="image/*" capture onChange={e => addReceipt(e.target.files)} className="hidden" />
              <input ref={fileInputRef} type="file" accept="image/*,.pdf" onChange={e => addReceipt(e.target.files)} className="hidden" />
            </div>

            {/* Facility Selection */}
            {cardholder?.facility_ids?.length > 1 && (
              <div>
                <Label>Which Facility? *</Label>
                <Select value={selectedFacility} onValueChange={setSelectedFacility}>
                  <SelectTrigger className="mt-2">
                    <SelectValue placeholder="Select..." />
                  </SelectTrigger>
                  <SelectContent>
                    {[...cardholder.facility_ids]
                      .map(fid => ({ fid, name: facilities.find(f => f.id === fid)?.name || fid }))
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map(({ fid, name }) => (
                        <SelectItem key={fid} value={fid}>{name}</SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* GL Code Selection */}
            <div>
              <Label>GL Code *</Label>
              <Select value={selectedGLCode} onValueChange={setSelectedGLCode}>
                <SelectTrigger className="mt-2">
                  <SelectValue placeholder="Select GL code..." />
                </SelectTrigger>
                <SelectContent>
                  {[...coaCodes].sort((a, b) => (a.code || 0) - (b.code || 0)).map(coa => (
                    <SelectItem key={coa.id} value={coa.code}>
                      {coa.code} — {coa.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Notes */}
            <div>
              <Label>Notes (optional)</Label>
              <Textarea
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="Add any notes about this expense..."
                className="mt-2 h-20"
              />
            </div>

            {/* Submit Button */}
            <Button
              onClick={() => submitMutation.mutate()}
              disabled={!selectedGLCode || !receipt || submitting || submitMutation.isPending}
              className="w-full h-12 text-base font-semibold bg-green-600 hover:bg-green-700"
            >
              {submitMutation.isPending ? (
                <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Submitting...</>
              ) : (
                <><CheckCircle2 className="w-4 h-4 mr-2" />Submit Receipt</>
              )}
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Footer */}
      <div className="text-center mt-4 text-xs text-muted-foreground">
        <p>Please submit your receipt within 24 hours of the charge.</p>
      </div>
    </div>
  );
}