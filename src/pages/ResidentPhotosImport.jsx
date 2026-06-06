import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Upload, Image as ImageIcon, CheckCircle2, AlertCircle } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";

export default function ResidentPhotosImport() {
  const { toast } = useToast();
  const [uploading, setUploading] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [files, setFiles] = useState([]);
  const [results, setResults] = useState(null);

  const handleFileSelect = async (e) => {
    const selectedFiles = Array.from(e.target.files || []);
    if (selectedFiles.length === 0) return;

    setUploading(true);
    try {
      const uploadedImages = [];

      for (const file of selectedFiles) {
        const reader = new FileReader();
        const base64Promise = new Promise((resolve, reject) => {
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const base64Data = await base64Promise;
        
        uploadedImages.push({
          filename: file.name,
          base64Data,
          mimeType: file.type,
        });
      }

      setFiles(uploadedImages);
      toast({
        title: "Files uploaded",
        description: `${uploadedImages.length} image(s) ready to process`,
      });
    } catch (err) {
      toast({
        title: "Upload error",
        description: err.message,
        variant: "destructive",
      });
    }
    setUploading(false);
  };

  const handleProcessImages = async () => {
    if (files.length === 0) {
      toast({
        title: "No files",
        description: "Please upload images first",
        variant: "destructive",
      });
      return;
    }

    setProcessing(true);
    try {
      const response = await base44.functions.invoke("uploadPhotoToSupabase", {
        imageData: files,
      });

      setResults(response.data);
      toast({
        title: "Processing complete",
        description: `Updated ${response.data.updated.length} residents`,
      });
    } catch (err) {
      toast({
        title: "Error",
        description: err.message,
        variant: "destructive",
      });
    }
    setProcessing(false);
  };

  return (
    <div className="max-w-3xl mx-auto py-6 space-y-6">
      <PageHeader
        title="Resident Photo Import"
        description="Upload photos and match them to residents by filename"
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">How It Works</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <div>
            <p className="font-medium text-foreground mb-1">1. Name Matching</p>
            <p>Use filenames like "CalebMorris.jpg" or "CHARLES_BRADSHAW.jpg". The system will match first and last names to residents (middle names are ignored).</p>
          </div>
          <div>
            <p className="font-medium text-foreground mb-1">2. Upload to Supabase</p>
            <p>Images are uploaded securely to your Supabase Storage bucket.</p>
          </div>
          <div>
            <p className="font-medium text-foreground mb-1">3. Update Resident</p>
            <p>The Supabase image URL is saved to matching resident records as profile photos.</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Upload Images</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="border-2 border-dashed border-border rounded-lg p-8 text-center cursor-pointer hover:bg-muted/30 transition-colors" onClick={() => document.getElementById("file-input")?.click()}>
            <ImageIcon className="w-8 h-8 mx-auto mb-3 text-muted-foreground" />
            <p className="text-sm font-medium text-foreground mb-1">Click to upload or drag and drop</p>
            <p className="text-xs text-muted-foreground">PNG, JPG, GIF up to 10MB each</p>
            <input
              id="file-input"
              type="file"
              multiple
              accept="image/*"
              onChange={handleFileSelect}
              className="hidden"
            />
          </div>

          {files.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Selected ({files.length}):</p>
              <div className="space-y-1 max-h-48 overflow-y-auto">
                {files.map((f, i) => (
                  <div key={i} className="text-xs bg-muted/50 p-2 rounded flex items-center justify-between">
                    <span>{f.filename}</span>
                    <Badge variant="outline" className="text-xs">Ready</Badge>
                  </div>
                ))}
              </div>
            </div>
          )}

          <Button
            onClick={handleProcessImages}
            disabled={processing || files.length === 0}
            className="w-full"
          >
            {processing ? "Processing..." : files.length > 0 ? `Process ${files.length} Image${files.length !== 1 ? "s" : ""}` : "Upload Images First"}
          </Button>
        </CardContent>
      </Card>

      {results && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Results</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-3 gap-4">
              <div className="bg-green-50 rounded-lg p-3 text-center">
                <div className="text-2xl font-bold text-green-700">{results.updated.length}</div>
                <div className="text-xs text-green-600">Photos Updated</div>
              </div>
              <div className="bg-amber-50 rounded-lg p-3 text-center">
                <div className="text-2xl font-bold text-amber-700">{results.notFound.length}</div>
                <div className="text-xs text-amber-600">Not Matched</div>
              </div>
              <div className="bg-red-50 rounded-lg p-3 text-center">
                <div className="text-2xl font-bold text-red-700">{results.errors.length}</div>
                <div className="text-xs text-red-600">Errors</div>
              </div>
            </div>

            {results.updated.length > 0 && (
              <div>
                <p className="font-medium text-sm mb-2 text-green-700">✓ Updated</p>
                <div className="space-y-2">
                  {results.updated.map((r, i) => (
                    <div key={i} className="text-sm bg-green-50 p-3 rounded flex items-start gap-3">
                      <CheckCircle2 className="w-4 h-4 text-green-600 mt-0.5 shrink-0" />
                      <div>
                        <p className="font-medium text-foreground">{r.resident}</p>
                        <p className="text-xs text-muted-foreground">Photo updated and cropped</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {results.notFound.length > 0 && (
              <div>
                <p className="font-medium text-sm mb-2 text-amber-700">⚠️ Not Matched</p>
                <div className="space-y-2">
                  {results.notFound.map((r, i) => (
                    <div key={i} className="text-sm bg-amber-50 p-3 rounded flex items-start gap-3">
                      <AlertCircle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                      <div>
                        <p className="text-foreground">{r.name || r.filename}</p>
                        <p className="text-xs text-muted-foreground">{r.reason || "No resident match found"}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {results.errors.length > 0 && (
              <div>
                <p className="font-medium text-sm mb-2 text-red-700">✗ Errors</p>
                <div className="space-y-2">
                  {results.errors.map((e, i) => (
                    <Alert key={i} variant="destructive" className="py-2">
                      <AlertCircle className="w-4 h-4" />
                      <AlertDescription className="text-sm ml-2">
                        {e.filename}: {e.error}
                      </AlertDescription>
                    </Alert>
                  ))}
                </div>
              </div>
            )}

            <Button
              onClick={() => {
                setFiles([]);
                setResults(null);
              }}
              variant="outline"
              className="w-full"
            >
              Import More Photos
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}