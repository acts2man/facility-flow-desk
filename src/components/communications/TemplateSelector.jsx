import React, { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { MessageSquare } from "lucide-react";

const TEMPLATES = [
  {
    id: "past_due_reminder",
    name: "Past Due Reminder",
    category: "billing",
    description: "Simple reminder about overdue account",
    template: "Hi {name}, this is a reminder that your account has a past due balance of ${amount}. Please contact us at {facility_phone} to make a payment. Thank you."
  },
  {
    id: "overdue_invoice",
    name: "Overdue Invoice",
    category: "billing",
    description: "Notification about specific overdue invoice",
    template: "Hello {name}, Invoice #{invoice_id} for ${amount} was due on {due_date} and is now overdue. Please remit payment immediately by calling {facility_phone}. Thank you."
  },
  {
    id: "payment_plan",
    name: "Payment Plan Offer",
    category: "billing",
    description: "Offer payment plan arrangement",
    template: "Hi {name}, we understand you have a balance of ${amount}. We'd like to help. Please contact us at {facility_phone} to discuss a payment plan that works for you."
  },
  {
    id: "billing_update",
    name: "Billing Update",
    category: "billing",
    description: "General billing status update",
    template: "Hello {name}, your current account balance is ${amount}. For questions about your charges or to make a payment, please call {facility_phone}. Thank you for your business."
  }
];

const AVAILABLE_VARIABLES = [
  { key: "name", label: "Recipient Name", example: "John" },
  { key: "amount", label: "Amount Due", example: "1,250.00" },
  { key: "invoice_id", label: "Invoice Number", example: "INV-2026-001" },
  { key: "due_date", label: "Due Date", example: "03/31/2026" },
  { key: "facility_phone", label: "Facility Phone", example: "(916) 555-0123" }
];

export default function TemplateSelector({ onSelectTemplate, onInsertVariable }) {
  const [selectedTemplateId, setSelectedTemplateId] = useState(null);
  const [showVariables, setShowVariables] = useState(false);

  const selectedTemplate = TEMPLATES.find(t => t.id === selectedTemplateId);

  return (
    <div className="space-y-4">
      {/* Templates Grid */}
      <div>
        <h3 className="text-sm font-semibold text-foreground mb-3">Quick Templates</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {TEMPLATES.map(template => (
            <Card
              key={template.id}
              className={`cursor-pointer transition-all ${
                selectedTemplateId === template.id
                  ? "ring-2 ring-primary border-primary"
                  : "hover:border-primary/50"
              }`}
              onClick={() => {
                setSelectedTemplateId(template.id);
                onSelectTemplate(template);
              }}
            >
              <CardContent className="p-3">
                <div className="flex items-start justify-between gap-2 mb-1">
                  <h4 className="font-medium text-sm text-foreground">{template.name}</h4>
                  <Badge variant="outline" className="text-xs">{template.category}</Badge>
                </div>
                <p className="text-xs text-muted-foreground line-clamp-2">{template.description}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      {/* Variable Reference */}
      <div>
        <button
          onClick={() => setShowVariables(!showVariables)}
          className="text-sm text-primary hover:underline font-medium flex items-center gap-1.5"
        >
          <MessageSquare className="w-3.5 h-3.5" />
          {showVariables ? "Hide" : "Show"} Available Variables
        </button>

        {showVariables && (
          <Card className="mt-3 bg-muted/30">
            <CardContent className="p-3">
              <div className="space-y-2">
                {AVAILABLE_VARIABLES.map(variable => (
                  <div key={variable.key} className="flex items-center justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <code className="text-xs font-mono bg-background px-2 py-1 rounded border border-border">
                        {`{${variable.key}}`}
                      </code>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {variable.label} — e.g., "{variable.example}"
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs shrink-0"
                      onClick={() => onInsertVariable(`{${variable.key}}`)}
                    >
                      Insert
                    </Button>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Selected Template Preview */}
      {selectedTemplate && (
        <Card className="bg-blue-50 border-blue-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Template Preview</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">
              {selectedTemplate.template}
            </p>
            <p className="text-xs text-muted-foreground mt-2">
              {selectedTemplate.template.length} characters (limit: 160 per SMS)
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}