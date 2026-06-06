import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { RefreshCw, Copy, CheckCircle2, AlertCircle, Clock } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { format, parseISO } from "date-fns";
import { useToast } from "@/components/ui/use-toast";

export default function ResendWebhookDebug() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [limit, setLimit] = useState(50);

  const webhookUrl = "https://sacseniorcarecrm.com/api/resend/inbound";

  const { data: logs = [], isLoading, refetch } = useQuery({
    queryKey: ["resend-webhook-logs", statusFilter, limit],
    queryFn: async () => {
      const query = statusFilter !== "all" ? { processing_status: statusFilter } : {};
      const result = await base44.asServiceRole.entities.ResendInboundWebhookLog.filter(
        query,
        "-created_date",
        limit
      );
      return result || [];
    },
  });

  const handleCopyUrl = () => {
    navigator.clipboard.writeText(webhookUrl);
    toast({ title: "✓ Webhook URL copied to clipboard" });
  };

  const statusBadgeVariant = {
    pending: "outline",
    processing: "secondary",
    success: "default",
    failed: "destructive",
    duplicate: "outline",
  };

  const statusIcon = {
    pending: <Clock className="w-3.5 h-3.5" />,
    processing: <RefreshCw className="w-3.5 h-3.5 animate-spin" />,
    success: <CheckCircle2 className="w-3.5 h-3.5" />,
    failed: <AlertCircle className="w-3.5 h-3.5" />,
    duplicate: <AlertCircle className="w-3.5 h-3.5" />,
  };

  const stats = {
    total: logs.length,
    pending: logs.filter(l => l.processing_status === "pending").length,
    success: logs.filter(l => l.processing_status === "success").length,
    failed: logs.filter(l => l.processing_status === "failed").length,
    duplicate: logs.filter(l => l.processing_status === "duplicate").length,
    signatureVerified: logs.filter(l => l.webhook_signature_verified).length,
  };

  return (
    <div className="min-h-screen bg-background">
      <PageHeader
        title="Resend Inbound Webhook Debug"
        description="Monitor webhook events from Resend inbound email receiving"
      >
        <Button onClick={() => refetch()} disabled={isLoading} size="sm" variant="outline">
          <RefreshCw className="w-4 h-4 mr-2" />
          Refresh
        </Button>
      </PageHeader>

      <div className="max-w-6xl mx-auto p-6 space-y-6">
        {/* Webhook URL Card */}
        <Card className="border-blue-200 bg-blue-50">
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-blue-600" />
              Resend Webhook Configuration
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <p className="text-sm font-semibold text-foreground mb-2">Paste this URL into Resend's webhook settings:</p>
              <div className="flex items-center gap-2 p-3 bg-background border rounded-lg font-mono text-sm">
                <code className="flex-1 truncate">{webhookUrl}</code>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={handleCopyUrl}
                  className="shrink-0"
                >
                  <Copy className="w-4 h-4" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                Configure Resend to send all email events (email.received, bounce, complaint, etc.) to this URL.
              </p>
            </div>
            <div className="p-3 bg-background rounded-lg text-sm space-y-1 text-muted-foreground">
              <p><strong>Domain:</strong> inbox.sacseniorcarecrm.com</p>
              <p><strong>Endpoint:</strong> POST /api/resend/inbound</p>
              <p><strong>Signature verification:</strong> ✓ HMAC-SHA256 (when RESEND_WEBHOOK_SECRET is configured)</p>
            </div>
          </CardContent>
        </Card>

        {/* Stats Cards */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          {[
            { label: "Total", value: stats.total, variant: "default" },
            { label: "Pending", value: stats.pending, variant: "secondary" },
            { label: "Success", value: stats.success, variant: "outline" },
            { label: "Failed", value: stats.failed, variant: "destructive" },
            { label: "Duplicate", value: stats.duplicate, variant: "outline" },
            { label: "Signature OK", value: stats.signatureVerified, variant: "outline" },
          ].map((stat) => (
            <Card key={stat.label}>
              <CardContent className="p-3 text-center">
                <p className="text-2xl font-bold">{stat.value}</p>
                <p className="text-xs text-muted-foreground mt-1">{stat.label}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Filters */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="flex-1">
            <label className="text-sm text-muted-foreground">Filter by status:</label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="processing">Processing</SelectItem>
                <SelectItem value="success">Success</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
                <SelectItem value="duplicate">Duplicate</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex-1">
            <label className="text-sm text-muted-foreground">Limit:</label>
            <Input
              type="number"
              min="10"
              max="500"
              value={limit}
              onChange={(e) => setLimit(parseInt(e.target.value) || 50)}
              className="mt-1"
            />
          </div>
        </div>

        {/* Logs Table */}
        {isLoading ? (
          <Card>
            <CardContent className="p-8 text-center text-muted-foreground">
              Loading webhook logs...
            </CardContent>
          </Card>
        ) : logs.length === 0 ? (
          <Card>
            <CardContent className="p-8 text-center text-muted-foreground">
              No webhook events yet. Waiting for Resend to send events to the configured URL.
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent Webhook Events ({logs.length})</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-3 max-h-96 overflow-y-auto">
                {logs.map((log) => (
                  <div
                    key={log.id}
                    className="p-4 border rounded-lg hover:bg-muted/50 transition"
                  >
                    <div className="flex items-start justify-between gap-3 mb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {statusIcon[log.processing_status] || null}
                        <div>
                          <p className="font-semibold text-sm">{log.event_type}</p>
                          <p className="text-xs text-muted-foreground">
                            {log.created_date ? format(parseISO(log.created_date), "MMM d, yyyy HH:mm:ss") : "—"}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {log.webhook_signature_verified && (
                          <Badge variant="outline" className="text-xs">✓ Signed</Badge>
                        )}
                        <Badge variant={statusBadgeVariant[log.processing_status]} className="text-xs">
                          {log.processing_status}
                        </Badge>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-muted-foreground mb-2">
                      {log.resend_event_id && (
                        <p><strong>Event ID:</strong> <code className="font-mono">{log.resend_event_id.slice(0, 16)}...</code></p>
                      )}
                      {log.resend_email_id && (
                        <p><strong>Email ID:</strong> <code className="font-mono">{log.resend_email_id.slice(0, 16)}...</code></p>
                      )}
                      {log.message_id && (
                        <p><strong>Message ID:</strong> <code className="font-mono">{log.message_id.slice(0, 16)}...</code></p>
                      )}
                    </div>

                    {log.error_message && (
                      <p className="text-xs text-destructive mt-2">
                        <strong>Error:</strong> {log.error_message}
                      </p>
                    )}

                    {log.signature_verification_error && (
                      <p className="text-xs text-amber-600 mt-2">
                        <strong>Signature note:</strong> {log.signature_verification_error}
                      </p>
                    )}

                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer font-semibold text-primary hover:underline">
                        View raw payload
                      </summary>
                      <pre className="mt-2 p-2 bg-muted rounded overflow-x-auto text-xs max-h-40 overflow-y-auto">
                        {log.raw_payload_json ? JSON.stringify(JSON.parse(log.raw_payload_json), null, 2) : "—"}
                      </pre>
                    </details>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}