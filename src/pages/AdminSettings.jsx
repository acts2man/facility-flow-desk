import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { CheckCircle, Info } from "lucide-react";
import AgentManagement from "@/pages/AgentManagement";
import BackfillCardReceiptsButton from "@/components/admin/BackfillCardReceiptsButton";

const DEFAULT_SETTINGS = {
  AUTO_FILL_LLC_ID_FROM_LICENSE: { enabled: true },
  SANDBOX_MULTI_PAYER_ENABLED: { enabled: false }
};

export default function AdminSettings() {
  const [settingsMap, setSettingsMap] = useState(DEFAULT_SETTINGS);
  const [feedback, setFeedback] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadSettings = async () => {
      try {
        const settings = await base44.entities.SystemSetting?.list() || [];
        const map = { ...DEFAULT_SETTINGS };
        settings.forEach(s => { map[s.key] = s.value; });
        setSettingsMap(map);
      } catch (error) {
        console.error("Error loading settings:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadSettings();
  }, []);

  const handleSave = async (key) => {
    try {
      const existing = (await base44.entities.SystemSetting?.filter?.({ key }) || []).filter(s => s.key === key)?.[0];
      if (existing) {
        await base44.entities.SystemSetting.update(existing.id, { value: settingsMap[key] });
      } else {
        await base44.entities.SystemSetting.create({ key, value: settingsMap[key], description: key });
      }
      setFeedback(`✓ ${key} saved successfully`);
      setTimeout(() => setFeedback(""), 3000);
    } catch (error) {
      console.error("Error saving setting:", error);
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="System Settings"
        description="Configure global system behavior and preferences"
      />

      {feedback && (
        <Alert className="mb-6 bg-green-50 border-green-200">
          <CheckCircle className="w-4 h-4 text-green-700" />
          <AlertDescription className="text-green-800">{feedback}</AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue="imports" className="w-full">
        <TabsList>
          <TabsTrigger value="imports">Data Imports</TabsTrigger>
          <TabsTrigger value="billing">Billing & Payers</TabsTrigger>
          <TabsTrigger value="agents">Agents</TabsTrigger>
          <TabsTrigger value="sla">SLA Settings</TabsTrigger>
          <TabsTrigger value="notifications">Notifications</TabsTrigger>
          <TabsTrigger value="maintenance">Maintenance</TabsTrigger>
        </TabsList>

        <TabsContent value="imports">
          <Card>
            <CardHeader>
              <CardTitle>LLC ID Auto-Fill from License Number</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium">Enable Auto-Fill</label>
                <Switch
                  checked={settingsMap.AUTO_FILL_LLC_ID_FROM_LICENSE?.enabled}
                  onCheckedChange={checked => {
                    setSettingsMap({
                      ...settingsMap,
                      AUTO_FILL_LLC_ID_FROM_LICENSE: { enabled: checked }
                    });
                  }}
                />
              </div>
              <Alert className="bg-blue-50 border-blue-200">
                <Info className="w-4 h-4 text-blue-700" />
                <AlertDescription className="text-blue-800">
                  <strong>Matching Logic:</strong><br />
                  CSV LLC License # → match to LLC.fein<br />
                  If both LLC ID and License # provided → verify they match<br />
                  Mismatch → row rejected<br />
                  Disabled → explicit LLC ID required
                </AlertDescription>
              </Alert>
              <Button onClick={() => handleSave("AUTO_FILL_LLC_ID_FROM_LICENSE")}>Save</Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="billing">
          <Card>
            <CardHeader>
              <CardTitle>Multi-Payer Billing Profiles</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium">Enable Multi-Payer Support</label>
                <Switch
                  checked={settingsMap.SANDBOX_MULTI_PAYER_ENABLED?.enabled}
                  onCheckedChange={checked => {
                    setSettingsMap({
                      ...settingsMap,
                      SANDBOX_MULTI_PAYER_ENABLED: { enabled: checked }
                    });
                  }}
                />
              </div>
              <Alert className="bg-blue-50 border-blue-200">
                <Info className="w-4 h-4 text-blue-700" />
                <AlertDescription className="text-blue-800">
                  Allow multiple active billing profiles per resident from different payers.<br />
                  <strong>Use cases:</strong> multi-source funding, payer transitions, split billing, sandbox testing<br />
                  <strong>Example:</strong> 2 billing profiles totaling $6,000/month
                </AlertDescription>
              </Alert>
              <Button onClick={() => handleSave("SANDBOX_MULTI_PAYER_ENABLED")}>Save</Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="agents">
          <AgentManagement />
        </TabsContent>

        <TabsContent value="sla">
          <Card>
            <CardContent className="pt-6">
              <p className="text-muted-foreground">SLA settings coming soon...</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="notifications">
          <Card>
            <CardContent className="pt-6">
              <p className="text-muted-foreground">Notification settings coming soon...</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="maintenance">
          <Card className="border-amber-200 bg-amber-50/30">
            <CardHeader>
              <CardTitle>One-time: Backfill card receipts</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <BackfillCardReceiptsButton />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}