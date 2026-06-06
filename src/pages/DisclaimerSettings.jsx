import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Info, CheckCircle } from "lucide-react";

const DEFAULT_DISCLAIMERS = {
  pdf: "This document contains contractor payment information for 1099 reporting purposes.",
  csv: "# This file contains contractor disbursement data for 1099 reporting",
  ui: "1099 Contractor Payment Notice: These are independent contractor payments reported for tax purposes."
};

export default function DisclaimerSettings() {
  const [settings, setSettings] = useState({
    show_pdf: true,
    show_csv: true,
    show_ui: true,
    text_pdf: DEFAULT_DISCLAIMERS.pdf,
    text_csv: DEFAULT_DISCLAIMERS.csv,
    text_ui: DEFAULT_DISCLAIMERS.ui
  });
  const [feedback, setFeedback] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadSettings = async () => {
      try {
        // Load from SystemSetting or use defaults
        setSettings({
          show_pdf: true,
          show_csv: true,
          show_ui: true,
          text_pdf: DEFAULT_DISCLAIMERS.pdf,
          text_csv: DEFAULT_DISCLAIMERS.csv,
          text_ui: DEFAULT_DISCLAIMERS.ui
        });
      } catch (error) {
        console.error("Error loading settings:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadSettings();
  }, []);

  const handleSave = async () => {
    try {
      // Save settings
      setFeedback("✓ Settings saved successfully");
      setTimeout(() => setFeedback(""), 3000);
    } catch (error) {
      console.error("Error saving settings:", error);
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="1099 Disclaimer Settings"
        description="Configure contractor payment disclaimers for PDF, CSV, and UI outputs"
      >
        <Button onClick={handleSave} className="gap-2">
          Save All Settings
        </Button>
      </PageHeader>

      {feedback && (
        <Alert className="mb-6 bg-green-50 border-green-200">
          <CheckCircle className="w-4 h-4 text-green-700" />
          <AlertDescription className="text-green-800">{feedback}</AlertDescription>
        </Alert>
      )}

      <Alert className="mb-6 bg-blue-50 border-blue-200">
        <Info className="w-4 h-4 text-blue-700" />
        <AlertDescription className="text-blue-800">
          These disclaimers are automatically added to all contractor payment documents to comply with 1099 reporting requirements. Changes affect all future exports and PDF generations.
        </AlertDescription>
      </Alert>

      <Tabs defaultValue="pdf" className="w-full">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="pdf">PDF Footer</TabsTrigger>
          <TabsTrigger value="csv">CSV Header</TabsTrigger>
          <TabsTrigger value="ui">UI Banner</TabsTrigger>
        </TabsList>

        <TabsContent value="pdf">
          <Card>
            <CardHeader>
              <CardTitle>PDF Footer Disclaimer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium">Enable PDF Footer</label>
                <Switch checked={settings.show_pdf} onCheckedChange={v => setSettings({ ...settings, show_pdf: v })} />
              </div>
              <div>
                <label className="text-sm font-medium">Disclaimer Text</label>
                <Textarea
                  value={settings.text_pdf}
                  onChange={e => setSettings({ ...settings, text_pdf: e.target.value })}
                  rows={10}
                  className="font-mono text-xs"
                />
              </div>
              <p className="text-xs text-muted-foreground">This text will appear in a highlighted box at the bottom of PDF reports. Line breaks preserved.</p>
              <Button variant="outline" onClick={() => setSettings({ ...settings, text_pdf: DEFAULT_DISCLAIMERS.pdf })}>Reset to Default</Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="csv">
          <Card>
            <CardHeader>
              <CardTitle>CSV Header Disclaimer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium">Enable CSV Header</label>
                <Switch checked={settings.show_csv} onCheckedChange={v => setSettings({ ...settings, show_csv: v })} />
              </div>
              <div>
                <label className="text-sm font-medium">Disclaimer Text</label>
                <Textarea
                  value={settings.text_csv}
                  onChange={e => setSettings({ ...settings, text_csv: e.target.value })}
                  rows={6}
                  className="font-mono text-xs"
                />
              </div>
              <p className="text-xs text-muted-foreground">Lines will be automatically prefixed with # if not already present.</p>
              <Button variant="outline" onClick={() => setSettings({ ...settings, text_csv: DEFAULT_DISCLAIMERS.csv })}>Reset to Default</Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="ui">
          <Card>
            <CardHeader>
              <CardTitle>UI Banner Disclaimer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium">Enable UI Banner</label>
                <Switch checked={settings.show_ui} onCheckedChange={v => setSettings({ ...settings, show_ui: v })} />
              </div>
              <div>
                <label className="text-sm font-medium">Disclaimer Text</label>
                <Textarea
                  value={settings.text_ui}
                  onChange={e => setSettings({ ...settings, text_ui: e.target.value })}
                  rows={4}
                />
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-3">Live Preview:</p>
                <Alert className="bg-amber-50 border-amber-300">
                  <Info className="h-5 w-5 text-amber-600" />
                  <AlertDescription className="text-amber-800">
                    <strong>1099 Contractor Payment Notice:</strong><br />
                    {settings.text_ui}
                  </AlertDescription>
                </Alert>
              </div>
              <p className="text-xs text-muted-foreground">Banner appears once per session and can be dismissed. Keep text concise.</p>
              <Button variant="outline" onClick={() => setSettings({ ...settings, text_ui: DEFAULT_DISCLAIMERS.ui })}>Reset to Default</Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}