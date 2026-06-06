import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Download, Upload } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";

const TEMPLATE_CSV = `first_name,last_name,date_of_birth,gender,move_in_date,status,facility_name,room_number,room_type,bed_slot
John,Doe,1950-01-15,male,2026-03-26,placed,Sunset Care Home,101,private,A
Jane,Smith,1945-06-20,female,2026-03-26,placed,Sunset Care Home,102,shared_female,A
Robert,Johnson,1948-03-10,male,2026-03-27,placed,Sunset Care Home,102,shared_female,B
Patricia,Williams,1952-11-05,female,2026-03-27,placed,Hillside Manor,201,shared_female,A`;

export default function ResidentImport() {
  const { toast } = useToast();
  const [csvText, setCsvText] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState(null);

  const downloadTemplate = () => {
    const element = document.createElement("a");
    element.setAttribute("href", "data:text/csv;charset=utf-8," + encodeURIComponent(TEMPLATE_CSV));
    element.setAttribute("download", "resident_import_template.csv");
    element.style.display = "none";
    document.body.appendChild(element);
    element.click();
    document.body.removeChild(element);
    toast({ title: "Template downloaded", description: "resident_import_template.csv" });
  };

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      setCsvText(event.target?.result || "");
    };
    reader.readAsText(file);
  };

  const executeImport = async () => {
    if (!csvText.trim()) {
      toast({ title: "Error", description: "Please paste or upload CSV data", variant: "destructive" });
      return;
    }
    setLoading(true);
    try {
      const response = await base44.functions.invoke("importResidents", { csv_text: csvText });
      setResults(response.data);
      if (response.data.errors === 0) {
        toast({ title: "Success!", description: `${response.data.created} created, ${response.data.matched} matched, 0 errors` });
      } else {
        toast({ title: "Import completed", description: `${response.data.created} created, ${response.data.matched} matched, ${response.data.errors} errors`, variant: "default" });
      }
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setLoading(false);
  };

  return (
    <div className="max-w-4xl mx-auto py-6 space-y-6">
      <PageHeader 
        title="Resident Import" 
        description="Import residents and auto-assign them to beds based on facility, room, and type"
      />

      {/* Instructions */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">How It Works</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <div>
            <p className="font-medium text-foreground mb-1">1. Download & Fill Template</p>
            <p>Download the template CSV below. Fill in resident details with their placement:</p>
            <ul className="list-disc list-inside mt-1 space-y-0.5 text-xs">
              <li><strong>first_name, last_name, date_of_birth, gender</strong> - Resident info</li>
              <li><strong>move_in_date</strong> - When they're moving in (YYYY-MM-DD)</li>
              <li><strong>facility_name</strong> - Exact facility name (e.g., "Sunset Care Home")</li>
              <li><strong>room_number</strong> - Room number (e.g., "101")</li>
              <li><strong>room_type</strong> - Must be: private, shared_male, shared_female, or caregiver</li>
              <li><strong>bed_slot</strong> - Bed label in that room (e.g., "A", "B", "1", "2")</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-foreground mb-1">2. Upload & Import</p>
            <p>Upload your filled CSV. The system validates each row and auto-creates:</p>
            <ul className="list-disc list-inside mt-1 text-xs">
              <li>Resident record with the data provided</li>
              <li>Active assignment linking the resident to the specific bed</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-foreground mb-1">3. Review Results</p>
            <p>See which residents were created and which rows had errors (e.g., room not found).</p>
          </div>
        </CardContent>
      </Card>

      {/* Template Download */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Step 1: Download Template</CardTitle>
        </CardHeader>
        <CardContent>
          <Button onClick={downloadTemplate} variant="outline" className="gap-2">
            <Download className="w-4 h-4" />
            Download Template CSV
          </Button>
          <p className="text-xs text-muted-foreground mt-2">Contains example rows—replace with your resident data</p>
        </CardContent>
      </Card>

      {/* CSV Input */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Step 2: Upload or Paste CSV</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2">
            <input
              type="file"
              accept=".csv"
              onChange={handleFileUpload}
              className="hidden"
              id="csv-upload"
            />
            <Button variant="outline" onClick={() => document.getElementById("csv-upload")?.click()} className="gap-2">
              <Upload className="w-4 h-4" />
              Upload CSV File
            </Button>
          </div>
          <div>
            <label className="text-sm font-medium">Or paste CSV directly:</label>
            <textarea
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder="Paste CSV content here..."
              className="w-full h-32 mt-2 p-3 border border-input rounded-md font-mono text-xs bg-muted/30"
            />
          </div>
        </CardContent>
      </Card>

      {/* Import Button */}
      <Card>
        <CardContent className="pt-6">
          <Button onClick={executeImport} disabled={loading || !csvText.trim()} className="w-full" size="lg">
            {loading ? "Importing..." : "Import Residents"}
          </Button>
        </CardContent>
      </Card>

      {/* Results */}
      {results && (
        <Card className={results.errors === 0 ? "border-green-300 bg-green-50" : "border-amber-300 bg-amber-50"}>
          <CardHeader>
            <CardTitle className="text-base">Import Results</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div className="bg-white rounded p-3 border border-border">
                <p className="text-2xl font-bold text-green-700">{results.created}</p>
                <p className="text-xs text-muted-foreground">Created</p>
              </div>
              <div className="bg-white rounded p-3 border border-border">
                <p className="text-2xl font-bold text-blue-700">{results.matched}</p>
                <p className="text-xs text-muted-foreground">Matched</p>
              </div>
              <div className="bg-white rounded p-3 border border-border">
                <p className="text-2xl font-bold text-red-700">{results.errors}</p>
                <p className="text-xs text-muted-foreground">Errors</p>
              </div>
            </div>

            {results.details.created.length > 0 && (
              <div>
                <p className="font-medium text-sm mb-2 text-green-700">✓ New Residents Created:</p>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {results.details.created.map((r, i) => (
                    <div key={i} className="text-xs bg-white p-2 rounded border border-green-200">
                      <strong>{r.name}</strong> → {r.facility} / Room {r.room} / Bed {r.bed}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {results.details.matched.length > 0 && (
              <div>
                <p className="font-medium text-sm mb-2 text-blue-700">✓ Matched Existing Residents:</p>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {results.details.matched.map((r, i) => (
                    <div key={i} className="text-xs bg-white p-2 rounded border border-blue-200">
                      <strong>{r.name}</strong> → {r.facility} / Room {r.room} / Bed {r.bed}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {results.details.errors.length > 0 && (
              <div>
                <p className="font-medium text-sm mb-2 text-red-700">✗ Errors:</p>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {results.details.errors.map((e, i) => (
                    <div key={i} className="text-xs bg-white p-2 rounded border border-red-200">
                      <strong>Row {e.row}:</strong> {e.error}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <Button onClick={() => { setCsvText(""); setResults(null); }} variant="outline" className="w-full">
              Import Another Batch
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}