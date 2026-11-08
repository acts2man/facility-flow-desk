import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Send } from "lucide-react";
import { DEPARTMENT_EMAIL_CONFIG, getInternalDepartmentLabel } from "@/lib/departmentEmailConfig";
import { sendCrmMessageChecked } from "@/lib/crmSendResult";
import { useToast } from "@/components/ui/use-toast";
import { useReadOnlyMode } from "@/lib/AuthContext";
import { READ_ONLY_MESSAGE } from "@/components/ReadOnlyTooltip";

// Use the internal label here — this dropdown is shown inside the CRM, so
// it must say "Placement" not the external "Senior Advisors" identity.
const DEPARTMENTS = Object.entries(DEPARTMENT_EMAIL_CONFIG).map(([key, cfg]) => ({
  key,
  label: cfg.department_label || cfg.department_name || key,
  inbox: cfg.inbox_email,
}));

export default function InternalComposeModal({ onClose, currentUser }) {
  const isReadOnly = useReadOnlyMode();
  const { toast } = useToast();
  const [fromDept, setFromDept] = useState(DEPARTMENTS[0]?.key || "");
  const [toDept, setToDept] = useState(DEPARTMENTS[1]?.key || "");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");

  const fromConfig = DEPARTMENT_EMAIL_CONFIG[fromDept];
  const toConfig = DEPARTMENT_EMAIL_CONFIG[toDept];

  const sendMutation = useMutation({
    mutationFn: async () => {
      if (!subject.trim() || !body.trim()) throw new Error("Subject and message are required");
      if (!toConfig?.inbox_email) throw new Error("Invalid destination department");

      // crm-send-messages answers HTTP 200 even on failure; throw on { error } so onError keeps the window open.
      await sendCrmMessageChecked((name, args) => base44.functions.invoke(name, args), {
        type: "email",
        to_email: toConfig.inbox_email,
        from_email: fromConfig.public_email,
        from_display_name: fromConfig.display_name,
        reply_to_email: fromConfig.public_email,
        subject: subject.trim(),
        text: body.trim(),
        internal: true,
      });
    },
    onSuccess: () => {
      toast({ title: "Internal email sent", description: `Sent from ${getInternalDepartmentLabel(fromDept)} → ${getInternalDepartmentLabel(toDept)}` });
      onClose();
    },
    onError: (err) => {
      toast({ title: "Failed to send", description: err.message, variant: "destructive" });
    },
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Internal Department Email</DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">From Department</Label>
              <Select value={fromDept} onValueChange={setFromDept}>
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DEPARTMENTS.map(d => (
                    <SelectItem key={d.key} value={d.key}>{d.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fromConfig && (
                <p className="text-xs text-muted-foreground mt-1 truncate">{fromConfig.public_email}</p>
              )}
            </div>
            <div>
              <Label className="text-xs">To Department</Label>
              <Select value={toDept} onValueChange={setToDept}>
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DEPARTMENTS.map(d => (
                    <SelectItem key={d.key} value={d.key}>{d.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {toConfig && (
                <p className="text-xs text-muted-foreground mt-1 truncate">{toConfig.inbox_email}</p>
              )}
            </div>
          </div>

          <div>
            <Label className="text-xs">Subject</Label>
            <Input
              value={subject}
              onChange={e => setSubject(e.target.value)}
              placeholder="Internal correspondence subject…"
              className="mt-1"
            />
          </div>

          <div>
            <Label className="text-xs">Message</Label>
            <Textarea
              value={body}
              onChange={e => setBody(e.target.value)}
              placeholder="Write your internal message here…"
              rows={5}
              className="mt-1 resize-none"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            onClick={() => { if (!isReadOnly) sendMutation.mutate(); }}
            disabled={isReadOnly || sendMutation.isPending || !subject.trim() || !body.trim()}
            title={isReadOnly ? READ_ONLY_MESSAGE : undefined}
            className="gap-1.5"
          >
            {sendMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            Send Internal Email
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}