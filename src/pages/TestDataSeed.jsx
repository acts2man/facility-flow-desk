import React, { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";

export default function TestDataSeed() {
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const seedMutation = useMutation({
    mutationFn: async () => {
      const res = await base44.functions.invoke("seedTestData", {});
      return res.data;
    },
    onSuccess: (data) => {
      setResult(data);
      setError(null);
    },
    onError: (err) => {
      setError(err.response?.data || err.message);
      setResult(null);
    },
  });

  return (
    <div>
      <PageHeader
        title="Test Data Seeding"
        description="Generate realistic test data for development and testing"
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        {/* Info Card */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">What gets created:</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div>
              <p className="font-medium">📍 Facilities</p>
              <p className="text-xs text-muted-foreground">3 care homes (Abounding Peace, Sunrise Memory Care, Golden Years)</p>
            </div>
            <div>
              <p className="font-medium">🏪 Vendors</p>
              <p className="text-xs text-muted-foreground">15+ realistic vendors (PG&E, Costco, Amazon, Sysco, etc.)</p>
            </div>
            <div>
              <p className="font-medium">💰 Transactions</p>
              <p className="text-xs text-muted-foreground">60 bank transactions across 30 days, realistic amounts</p>
            </div>
            <div>
              <p className="font-medium">📊 Allocations</p>
              <p className="text-xs text-muted-foreground">Multi-split & single allocations with resident assignments</p>
            </div>
            <div>
              <p className="font-medium">🎯 Budgets</p>
              <p className="text-xs text-muted-foreground">Monthly budgets for all categories across facilities</p>
            </div>
          </CardContent>
        </Card>

        {/* Seed Button Card */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Ready to seed?</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              This will create test data to simulate a real billing environment. All data is safe to delete afterward.
            </p>
            <Button
              onClick={() => seedMutation.mutate()}
              disabled={seedMutation.isPending}
              className="w-full"
              size="lg"
            >
              {seedMutation.isPending ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Seeding...
                </>
              ) : (
                "Generate Test Data"
              )}
            </Button>
            {seedMutation.isPending && (
              <p className="text-xs text-muted-foreground animate-pulse">This may take 30-60 seconds...</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Results */}
      {result && (
        <Card className="border-green-200 bg-green-50">
          <CardHeader>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-green-600" />
              <CardTitle className="text-sm text-green-900">{result.message}</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="bg-white rounded-lg p-3 text-center border border-green-200">
                <p className="text-2xl font-bold text-green-700">{result.summary.facilities}</p>
                <p className="text-xs text-muted-foreground">Facilities</p>
              </div>
              <div className="bg-white rounded-lg p-3 text-center border border-green-200">
                <p className="text-2xl font-bold text-green-700">{result.summary.transactions}</p>
                <p className="text-xs text-muted-foreground">Transactions</p>
              </div>
              <div className="bg-white rounded-lg p-3 text-center border border-green-200">
                <p className="text-2xl font-bold text-green-700">{result.summary.allocations}</p>
                <p className="text-xs text-muted-foreground">Allocations</p>
              </div>
              <div className="bg-white rounded-lg p-3 text-center border border-green-200">
                <p className="text-2xl font-bold text-green-700">{result.summary.categories}</p>
                <p className="text-xs text-muted-foreground">Categories</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {error && (
        <Card className="border-red-200 bg-red-50">
          <CardHeader>
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-red-600" />
              <CardTitle className="text-sm text-red-900">Seeding Failed</CardTitle>
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            <p className="text-sm text-red-700">
              {typeof error === "string" ? error : error?.error || "Unknown error"}
            </p>
            {error?.logs && (
              <div className="mt-3 bg-red-100 rounded p-2 max-h-48 overflow-y-auto text-xs text-red-800 font-mono">
                {error.logs.map((log, i) => (
                  <div key={i}>{log}</div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Next Steps */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-sm">Next Steps:</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>✅ Go to <strong>Expense Coding</strong> to code transactions</p>
          <p>✅ Check <strong>Finance Dashboard</strong> for budget alerts</p>
          <p>✅ Review <strong>Transaction Reconciliation</strong> for reconciliation workflow</p>
          <p>✅ Create vendor rules in <strong>Expense Coding</strong> to test auto-suggestion</p>
        </CardContent>
      </Card>
    </div>
  );
}