import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Loader2 } from "lucide-react";

export default function AccountingIntegrations() {
  const [llcs, setLlcs] = useState([]);
  const [selectedLLC, setSelectedLLC] = useState("");
  const [integrationConfig, setIntegrationConfig] = useState(null);
  const [selectedIntegrationType, setSelectedIntegrationType] = useState("qbo");
  const [qboConfig, setQboConfig] = useState({ realm_id: "", auto_sync: true, sync_direction: "bidirectional" });
  const [qbDesktopConfig, setQbDesktopConfig] = useState({ middleware_endpoint: "", middleware_api_key: "", auto_sync: true, sync_direction: "bidirectional" });
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    const loadData = async () => {
      try {
        const llcData = await base44.entities.LLC?.filter({ status: "active" }) || [];
        setLlcs(llcData);
        if (llcData.length > 0) setSelectedLLC(llcData[0].id);
      } catch (error) {
        console.error("Error loading data:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  const handleSaveQBO = async () => {
    setIsSaving(true);
    try {
      const configData = {
        llc_id: selectedLLC,
        integration_type: "qbo",
        status: "active",
        config: qboConfig
      };
      if (integrationConfig?.integration_type === "qbo") {
        await base44.entities.IntegrationConfig?.update(integrationConfig.id, configData);
      } else {
        await base44.entities.IntegrationConfig?.create(configData);
      }
    } catch (error) {
      console.error("Error saving config:", error);
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="Accounting Integrations"
        description="Configure QuickBooks integration per LLC"
      />

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Select LLC</CardTitle>
        </CardHeader>
        <CardContent>
          <Select value={selectedLLC} onValueChange={setSelectedLLC}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {/* Value = canonical custom llc_id (CLAUDE.md §3 rule 3). Stored as-is on IntegrationConfig.llc_id at save. */}
              {sortLlcsByLabel(llcs).map(llc => (
                <SelectItem key={llc.id} value={llc.llc_id || llc.id}>{llcShortName(llc)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {selectedLLC && (
        <Tabs defaultValue="qbo" className="w-full">
          <TabsList>
            <TabsTrigger value="qbo">QuickBooks Online</TabsTrigger>
            <TabsTrigger value="qb_desktop">QB Desktop</TabsTrigger>
          </TabsList>

          <TabsContent value="qbo">
            <Card>
              <CardHeader>
                <CardTitle>QuickBooks Online Configuration</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <label className="text-sm font-medium">Realm ID</label>
                  <Input
                    placeholder="123456789"
                    value={qboConfig.realm_id}
                    onChange={e => setQboConfig({ ...qboConfig, realm_id: e.target.value })}
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">Sync Direction</label>
                  <Select value={qboConfig.sync_direction} onValueChange={v => setQboConfig({ ...qboConfig, sync_direction: v })}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="push_only">Push Only</SelectItem>
                      <SelectItem value="pull_only">Pull Only</SelectItem>
                      <SelectItem value="bidirectional">Bidirectional</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium">Auto Sync</label>
                  <Switch
                    checked={qboConfig.auto_sync}
                    onCheckedChange={v => setQboConfig({ ...qboConfig, auto_sync: v })}
                  />
                </div>
                <Button onClick={handleSaveQBO} disabled={isSaving} className="gap-2">
                  {isSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                  Save Configuration
                </Button>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="qb_desktop">
            <Card>
              <CardHeader>
                <CardTitle>QB Desktop Configuration</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <label className="text-sm font-medium">Middleware Endpoint</label>
                  <Input
                    value={qbDesktopConfig.middleware_endpoint}
                    onChange={e => setQbDesktopConfig({ ...qbDesktopConfig, middleware_endpoint: e.target.value })}
                  />
                </div>
                <div>
                  <label className="text-sm font-medium">API Key</label>
                  <Input
                    type="password"
                    value={qbDesktopConfig.middleware_api_key}
                    onChange={e => setQbDesktopConfig({ ...qbDesktopConfig, middleware_api_key: e.target.value })}
                  />
                </div>
                <Button className="gap-2">
                  Save Configuration
                </Button>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </>
  );
}