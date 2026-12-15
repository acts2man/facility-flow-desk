import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { AlertCircle, CheckCircle2, Copy, Mail } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { useToast } from "@/components/ui/use-toast";
import { DEPARTMENT_EMAIL_CONFIG, getConfiguredDepartmentKeys } from "@/lib/departmentEmailConfig";

export default function EmailOperationsSetup() {
  const { toast } = useToast();
  const [forwardingStatus, setForwardingStatus] = useState({});
  const [testingDept, setTestingDept] = useState(null);

  // Load forwarding status from settings
  const { data: settingsData = {} } = useQuery({
    queryKey: ["email-forwarding-status"],
    queryFn: async () => {
      try {
        const records = await base44.asServiceRole.entities.SystemSetting?.filter?.({
          key: { $regex: "email_forwarding_" },
        }) || [];
        const status = {};
        records.forEach(r => {
          const deptKey = r.key.replace("email_forwarding_", "");
          status[deptKey] = r.value?.configured || false;
        });
        setForwardingStatus(status);
        return status;
      } catch (err) {
        console.error("Failed to load forwarding status:", err);
        return {};
      }
    },
  });

  // Mutation to save forwarding status
  const updateForwardingMutation = useMutation({
    mutationFn: async (deptKey) => {
      const isConfigured = !forwardingStatus[deptKey];
      try {
        // Try to find existing setting
        const existing = await base44.asServiceRole.entities.SystemSetting?.filter?.({
          key: `email_forwarding_${deptKey}`,
        }).then(r => r?.[0]);

        if (existing) {
          await base44.asServiceRole.entities.SystemSetting.update(existing.id, {
            value: { configured: isConfigured },
          });
        } else {
          await base44.asServiceRole.entities.SystemSetting.create({
            key: `email_forwarding_${deptKey}`,
            value: { configured: isConfigured },
            description: `Email forwarding status for ${deptKey} department`,
          });
        }

        setForwardingStatus(prev => ({ ...prev, [deptKey]: isConfigured }));
        toast({
          title: isConfigured ? "✓ Forwarding enabled" : "✓ Forwarding disabled",
          description: `${DEPARTMENT_EMAIL_CONFIG[deptKey].department_name} department updated`,
        });
      } catch (err) {
        toast({
          title: "Error",
          description: err.message,
          variant: "destructive",
        });
      }
    },
  });

  const handleSendTestEmail = async (deptKey) => {
    setTestingDept(deptKey);
    try {
      const config = DEPARTMENT_EMAIL_CONFIG[deptKey];
      const response = await base44.functions.invoke("sendTestEmailToDepartment", {
        department_key: deptKey,
        reply_to_email: config.reply_to_email,
      });

      if (response?.data?.success) {
        toast({
          title: "✓ Test email sent",
          description: `Check ${config.reply_to_email} for the test message (it will appear as a new thread)`,
        });
      } else {
        toast({
          title: "Test email failed",
          description: response?.data?.error || "Unknown error",
          variant: "destructive",
        });
      }
    } catch (err) {
      toast({
        title: "Error",
        description: err.message,
        variant: "destructive",
      });
    } finally {
      setTestingDept(null);
    }
  };

  const copyToClipboard = (text) => {
    navigator.clipboard.writeText(text);
    toast({
      title: "✓ Copied to clipboard",
      description: text,
    });
  };

  return (
    <div className="min-h-screen bg-background">
      <PageHeader
        title="Email Operations Setup"
        description="Configure department email forwarding and test inbound routing"
      />

      <div className="max-w-5xl mx-auto p-6 space-y-6">
        {/* Overview */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">How Email Forwarding Works</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p>
              Email addresses registered under <code className="font-mono bg-muted px-1 rounded">sacseniorcarecrm.com</code> can forward
              incoming messages into the CRM's inbound email system.
            </p>
            <ol className="list-decimal list-inside space-y-2 text-muted-foreground">
              <li>A customer emails <code className="font-mono">billing@sacseniorcarecrm.com</code></li>
              <li>
                The domain provider forwards it to <code className="font-mono">billing@inbox.sacseniorcarecrm.com</code> (Resend Receiving)
              </li>
              <li>CRM receives the email and creates a thread in the Billing department</li>
              <li>Staff reply from the CRM, and replies automatically route back through the public email</li>
            </ol>
            <div className="mt-3 p-3 bg-blue-50 border border-blue-200 rounded text-blue-900 text-xs">
              <strong>During Testing:</strong> Configure your domain provider to send copies to BOTH the original mailbox AND the CRM inbound
              address. This allows you to verify emails are being forwarded correctly before decommissioning the original mailbox.
            </div>
          </CardContent>
        </Card>

        {/* Department Setup Cards */}
        <div className="grid gap-4 max-md:grid-cols-[minmax(0,1fr)]">
          {getConfiguredDepartmentKeys().map((deptKey) => {
            const config = DEPARTMENT_EMAIL_CONFIG[deptKey];
            const isConfigured = forwardingStatus[deptKey];

            return (
              <Card key={deptKey}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <CardTitle className="text-base">{config.department_name}</CardTitle>
                      <CardDescription className="text-xs mt-1">
                        {isConfigured && <span className="text-green-700">✓ Forwarding configured</span>}
                        {!isConfigured && <span className="text-amber-700">⚠ Forwarding not yet configured</span>}
                      </CardDescription>
                    </div>
                    <Badge variant={isConfigured ? "default" : "outline"}>
                      {isConfigured ? "Active" : "Pending"}
                    </Badge>
                  </div>
                </CardHeader>

                <CardContent className="space-y-4">
                  {/* Email Addresses */}
                  <div className="grid md:grid-cols-2 gap-4 max-md:grid-cols-[minmax(0,1fr)]">
                    <div>
                      <Label className="text-xs text-muted-foreground uppercase">Public Email (Customers Email This)</Label>
                      <div className="mt-2 p-3 bg-muted rounded-lg flex items-center justify-between">
                        <code className="font-mono text-sm min-w-0 break-all">{config.public_email}</code>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8"
                          onClick={() => copyToClipboard(config.public_email)}
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">
                        This is the address your customers and partners email. Configure your domain provider to forward this to the CRM inbound address.
                      </p>
                    </div>

                    <div>
                      <Label className="text-xs text-muted-foreground uppercase">CRM Inbound Email (Forwarding Destination)</Label>
                      <div className="mt-2 p-3 bg-muted rounded-lg flex items-center justify-between">
                        <code className="font-mono text-sm min-w-0 break-all">{config.reply_to_email}</code>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8"
                          onClick={() => copyToClipboard(config.reply_to_email)}
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">
                        This is where your domain provider sends emails. Handled by Resend Receiving.
                      </p>
                    </div>
                  </div>

                  {/* Forwarding Status Checkbox */}
                  <div className="flex items-start gap-3 p-3 bg-muted rounded-lg">
                    <Checkbox
                      id={`forward-${deptKey}`}
                      checked={isConfigured}
                      onCheckedChange={() => updateForwardingMutation.mutate(deptKey)}
                      disabled={updateForwardingMutation.isPending}
                    />
                    <div className="flex-1">
                      <Label htmlFor={`forward-${deptKey}`} className="text-sm font-medium cursor-pointer">
                        Forwarding Configured
                      </Label>
                      <p className="text-xs text-muted-foreground mt-1">
                        Check this box once you've set up the email forwarding in your domain provider. This is for tracking only.
                      </p>
                    </div>
                  </div>

                  {/* Test Button */}
                  <div className="flex gap-2">
                    <Button
                      onClick={() => handleSendTestEmail(deptKey)}
                      disabled={testingDept === deptKey}
                      variant="outline"
                      size="sm"
                      className="gap-2"
                    >
                      <Mail className="w-4 h-4" />
                      {testingDept === deptKey ? "Sending..." : "Send Test Email"}
                    </Button>
                    <p className="text-xs text-muted-foreground self-center">
                      A test email will be sent to the inbound address to verify routing.
                    </p>
                  </div>

                  {/* Instructions */}
                  <div className="pt-2 border-t space-y-2">
                    <p className="text-xs font-semibold">Setup Instructions:</p>
                    <ol className="text-xs text-muted-foreground space-y-1 list-decimal list-inside">
                      <li>Go to your domain provider's email forwarding settings</li>
                      <li>
                        Create a forwarding rule from <code className="font-mono">{config.public_email}</code> to{" "}
                        <code className="font-mono">{config.reply_to_email}</code>
                      </li>
                      <li>
                        <strong>During testing:</strong> Keep copies in the original mailbox to verify emails are arriving in the CRM
                      </li>
                      <li>Click "Send Test Email" to verify the forwarding is working</li>
                      <li>Once verified, check the "Forwarding Configured" box above</li>
                    </ol>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>

        {/* Common Issues */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <AlertCircle className="w-5 h-5 text-amber-600" />
              Troubleshooting
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div>
              <p className="font-semibold">Emails not appearing in CRM?</p>
              <p className="text-muted-foreground mt-1">
                Verify the forwarding rule is active in your domain provider. Check that emails are being sent to the correct inbound address (
                <code className="font-mono">*@inbox.sacseniorcarecrm.com</code>).
              </p>
            </div>
            <div>
              <p className="font-semibold">Replies not reaching customers?</p>
              <p className="text-muted-foreground mt-1">
                Ensure the Reply-To header is set correctly in the CRM's outbound email settings. The reply-to address must match the inbound receiving address for proper threading.
              </p>
            </div>
            <div>
              <p className="font-semibold">Duplicate emails?</p>
              <p className="text-muted-foreground mt-1">
                If you're keeping copies during testing, the same email may appear in both the original mailbox and the CRM. This is expected. Remove the copy-to setting once testing is complete.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}