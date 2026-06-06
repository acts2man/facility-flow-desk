import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { Clock, AlertTriangle, CheckCircle } from "lucide-react";

export default function SLAManagement() {
  const [rules, setRules] = useState([]);
  const [breaches, setBreaches] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadData = async () => {
      try {
        const [rulesData, breachesData] = await Promise.all([
          base44.entities.SlaRule?.list("-created_date", 100) || [],
          base44.entities.SlaBreach?.filter({ status: { $in: ["Open", "Breached", "Escalated"] } }) || []
        ]);
        setRules(rulesData);
        setBreaches(breachesData);
      } catch (error) {
        console.error("Error loading SLA data:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  return (
    <>
      <PageHeader
        title="SLA Management"
        description="Monitor service level agreements, track breaches, and manage compliance"
      />

      <Tabs defaultValue="analytics" className="w-full">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="analytics">Analytics</TabsTrigger>
          <TabsTrigger value="breaches">Active Breaches ({breaches.length})</TabsTrigger>
          <TabsTrigger value="rules">SLA Rules ({rules.length})</TabsTrigger>
          <TabsTrigger value="hours">Business Hours</TabsTrigger>
        </TabsList>

        <TabsContent value="analytics">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">Avg Resolution Time</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">—</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">Total Breaches</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{breaches.length}</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-red-700">Open Now</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold text-red-700">{breaches.filter(b => b.status === "Open").length}</p>
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardContent className="pt-6">
              <p className="text-muted-foreground">SLA analytics coming soon...</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="breaches">
          <Card>
            <CardContent className="pt-6">
              {breaches.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12">
                  <CheckCircle className="w-12 h-12 text-green-500 mb-3" />
                  <p className="text-lg font-semibold">All service levels are being met!</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {breaches.map(breach => (
                    <div key={breach.id} className="border rounded-lg p-4">
                      <p className="font-medium">{breach.rule_id} • {breach.entity_type}</p>
                      <p className="text-sm text-muted-foreground">Detected: {breach.detected_at}</p>
                      <Badge className="mt-2 bg-red-100 text-red-800">{breach.status}</Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="rules">
          <Card>
            <CardContent className="pt-6">
              <p className="text-muted-foreground">SLA Rules: {rules.length} configured</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="hours">
          <Card>
            <CardContent className="pt-6">
              <p className="text-muted-foreground">Business hours settings coming soon...</p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}