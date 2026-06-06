import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RefreshCw, CheckCircle2, AlertCircle, Clock } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { format, parseISO } from "date-fns";
import { useToast } from "@/components/ui/use-toast";
import { DEPARTMENT_EMAIL_CONFIG, getConfiguredDepartmentKeys } from "@/lib/departmentEmailConfig";

export default function InboundEmailDiagnostics() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [limit, setLimit] = useState(50);

  const { data: webhookLogs = [], isLoading: webhookLoading, refetch: refetchLogs } = useQuery({
    queryKey: ["webhook-logs", limit],
    queryFn: async () => {
      const result = await base44.asServiceRole.entities.ResendInboundWebhookLog.filter(
        {},
        "-created_date",
        limit
      );
      return result || [];
    },
  });

  const { data: threads = [], isLoading: threadsLoading } = useQuery({
    queryKey: ["diagnostic-threads", limit],
    queryFn: async () => {
      const result = await base44.asServiceRole.entities.CommunicationThread.filter(
        {},
        "-last_message_at",
        limit
      );
      return result || [];
    },
  });

  const { data: messages = [] } = useQuery({
    queryKey: ["diagnostic-messages", limit],
    queryFn: async () => {
      const result = await base44.asServiceRole.entities.CommunicationMessage.filter(
        {},
        "-created_date",
        limit
      );
      return result || [];
    },
  });

  // Stats
  const stats = {
    totalWebhooks: webhookLogs.length,
    successWebhooks: webhookLogs.filter(l => l.processing_status === "success").length,
    duplicateWebhooks: webhookLogs.filter(l => l.processing_status === "duplicate").length,
    failedWebhooks: webhookLogs.filter(l => l.processing_status === "failed").length,
    signedWebhooks: webhookLogs.filter(l => l.webhook_signature_verified).length,
    totalThreads: threads.length,
    inboundMessages: messages.filter(m => m.direction === "inbound").length,
  };

  const departmentBreakdown = threads.reduce((acc, t) => {
    const key = t.department_key || "unknown";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  return (
    <div className="min-h-screen bg-background">
      <PageHeader
        title="Inbound Email Diagnostics"
        description="Admin view of webhook processing, routing, threading, and error tracking"
      >
        <Button onClick={() => refetchLogs()} disabled={webhookLoading} size="sm" variant="outline">
          <RefreshCw className="w-4 h-4 mr-2" />
          Refresh
        </Button>
      </PageHeader>

      <div className="max-w-7xl mx-auto p-6 space-y-6">
        {/* Summary Stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            { label: "Total Webhooks", value: stats.totalWebhooks },
            { label: "Successful", value: stats.successWebhooks },
            { label: "Duplicates", value: stats.duplicateWebhooks },
            { label: "Failed", value: stats.failedWebhooks },
          ].map((stat) => (
            <Card key={stat.label}>
              <CardContent className="p-4 text-center">
                <p className="text-2xl font-bold">{stat.value}</p>
                <p className="text-xs text-muted-foreground mt-1">{stat.label}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          {[
            { label: "Communication Threads", value: stats.totalThreads },
            { label: "Inbound Messages", value: stats.inboundMessages },
            { label: "Signature Verified", value: stats.signedWebhooks },
          ].map((stat) => (
            <Card key={stat.label}>
              <CardContent className="p-4 text-center">
                <p className="text-2xl font-bold">{stat.value}</p>
                <p className="text-xs text-muted-foreground mt-1">{stat.label}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Department Breakdown */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Threads by Department</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
              {Object.entries(departmentBreakdown).map(([dept, count]) => (
                <div key={dept} className="p-3 bg-muted rounded-lg text-center">
                  <p className="text-lg font-bold">{count}</p>
                  <p className="text-xs text-muted-foreground capitalize">{dept}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Recent Webhook Events */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent Webhook Events ({webhookLogs.length})</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3 max-h-96 overflow-y-auto">
              {webhookLoading ? (
                <p className="text-sm text-muted-foreground text-center py-4">Loading...</p>
              ) : webhookLogs.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">No webhook events yet</p>
              ) : (
                webhookLogs.slice(0, 20).map((log) => (
                  <div key={log.id} className="p-3 border rounded-lg">
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div>
                        <p className="font-semibold text-sm">{log.event_type}</p>
                        <p className="text-xs text-muted-foreground">
                          {log.created_date ? format(parseISO(log.created_date), "MMM d HH:mm:ss") : "—"}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {log.webhook_signature_verified && (
                          <Badge variant="outline" className="text-xs">✓ Signed</Badge>
                        )}
                        <Badge
                          variant={
                            log.processing_status === "success" ? "default" :
                            log.processing_status === "duplicate" ? "outline" :
                            log.processing_status === "failed" ? "destructive" : "secondary"
                          }
                          className="text-xs"
                        >
                          {log.processing_status}
                        </Badge>
                      </div>
                    </div>

                    {log.resend_event_id && (
                      <p className="text-xs text-muted-foreground">
                        <code className="font-mono">event_id={log.resend_event_id.slice(0, 12)}...</code>
                      </p>
                    )}

                    {log.error_message && (
                      <p className="text-xs text-destructive mt-2">
                        <strong>Error:</strong> {log.error_message}
                      </p>
                    )}

                    {log.signature_verification_error && (
                      <p className="text-xs text-amber-600 mt-2">
                        <strong>Signature:</strong> {log.signature_verification_error}
                      </p>
                    )}

                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer text-primary hover:underline">Raw payload</summary>
                      <pre className="mt-1 p-2 bg-muted rounded text-xs overflow-x-auto max-h-24 overflow-y-auto">
                        {log.raw_payload_json ? JSON.stringify(JSON.parse(log.raw_payload_json), null, 2).slice(0, 500) : "—"}
                      </pre>
                    </details>
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>

        {/* Recent Communication Threads */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent Communication Threads ({threads.length})</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3 max-h-96 overflow-y-auto">
              {threadsLoading ? (
                <p className="text-sm text-muted-foreground text-center py-4">Loading...</p>
              ) : threads.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">No threads yet</p>
              ) : (
                threads.slice(0, 20).map((thread) => (
                  <div key={thread.id} className="p-3 border rounded-lg">
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="flex-1">
                        <p className="font-semibold text-sm">{thread.subject}</p>
                        <p className="text-xs text-muted-foreground">
                          {thread.created_date ? format(parseISO(thread.created_date), "MMM d HH:mm:ss") : "—"}
                        </p>
                      </div>
                      <Badge variant="outline" className="text-xs shrink-0">
                        {thread.department_key}
                      </Badge>
                    </div>

                    <div className="text-xs text-muted-foreground space-y-1">
                      <p><strong>Status:</strong> {thread.status}</p>
                      {thread.external_thread_key && (
                        <p><strong>Thread Key:</strong> <code className="font-mono">{thread.external_thread_key.slice(0, 12)}...</code></p>
                      )}
                      {thread.resident_id && (
                        <p className="text-green-700">✓ Linked to resident</p>
                      )}
                      {thread.contact_id && (
                        <p className="text-green-700">✓ Linked to contact</p>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>

        {/* Department Email Configuration */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Department Email Configuration</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {getConfiguredDepartmentKeys().map((deptKey) => {
                const config = DEPARTMENT_EMAIL_CONFIG[deptKey];
                return (
                  <div key={deptKey} className="p-3 border rounded-lg">
                    <p className="font-semibold text-sm capitalize">{config.department_name}</p>
                    <div className="text-xs text-muted-foreground space-y-1 mt-2">
                      <p><strong>From:</strong> <code className="font-mono">{config.public_email}</code></p>
                      <p><strong>Reply-To:</strong> <code className="font-mono">{config.reply_to_email}</code></p>
                      <p className="text-green-700 mt-2">✓ Configured — replies will route back to inbox</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>

        {/* Testing Checklist */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Testing Checklist</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm">
              <li className="flex items-start gap-2">
                <span className="text-muted-foreground mt-0.5">1.</span>
                <span>New email to <code className="font-mono bg-muted px-1 rounded text-xs">billing@inbox.sacseniorcarecrm.com</code></span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-muted-foreground mt-0.5">2.</span>
                <span>New email to <code className="font-mono bg-muted px-1 rounded text-xs">admissions@inbox.sacseniorcarecrm.com</code></span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-muted-foreground mt-0.5">3.</span>
                <span>Email from unknown sender (should route to unassigned)</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-muted-foreground mt-0.5">4.</span>
                <span>Email with attachment (verify attachment metadata stored)</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-muted-foreground mt-0.5">5.</span>
                <span>Duplicate webhook delivery (should be deduplicated)</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-muted-foreground mt-0.5">6.</span>
                <span>Email with "Re:" subject (should thread correctly)</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-muted-foreground mt-0.5">7.</span>
                <span>Email with "Fwd:" subject (should thread/handle properly)</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-muted-foreground mt-0.5">8.</span>
                <span>Email to unsupported address (should route to unassigned)</span>
              </li>
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}