import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MessageSquare, Mail } from "lucide-react";
import { useReadOnlyMode } from "@/lib/AuthContext";
import { READ_ONLY_MESSAGE } from "@/components/ReadOnlyTooltip";

export default function NewConversationDialog({ open, onOpenChange, onCreated }) {
  const isReadOnly = useReadOnlyMode();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [type, setType] = useState("sms");
  const [saving, setSaving] = useState(false);

  function normalize(p) {
    return (p || "").replace(/\D/g, "");
  }

  async function handleCreate() {
    if (!name.trim()) return;
    const convId = type === "sms" ? normalize(phone) : (email || "").toLowerCase().trim();
    if (!convId) return;

    setSaving(true);
    await base44.entities.CRMMessage.create({
      conversation_id: convId,
      contact_name: name.trim(),
      contact_phone: phone.trim() || null,
      contact_email: email.trim() || null,
      type: "note",
      direction: "internal",
      text: `Conversation started with ${name.trim()}`,
      sent_at: new Date().toISOString(),
    });
    setSaving(false);
    setName(""); setPhone(""); setEmail(""); setType("sms");
    onOpenChange(false);
    onCreated?.(convId);
  }

  const canSubmit = name.trim() && (type === "sms" ? normalize(phone).length >= 7 : email.includes("@"));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>New Conversation</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>Contact Name *</Label>
            <Input className="mt-1.5" placeholder="e.g. John Smith" value={name} onChange={e => setName(e.target.value)} />
          </div>

          {/* Channel selector */}
          <div>
            <Label>Channel</Label>
            <div className="flex gap-2 mt-1.5">
              <button
                onClick={() => setType("sms")}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-md border text-sm font-medium transition-colors ${type === "sms" ? "bg-primary/10 border-primary text-primary" : "border-input text-muted-foreground hover:bg-muted"}`}
              >
                <MessageSquare className="w-3.5 h-3.5" /> SMS
              </button>
              <button
                onClick={() => setType("email")}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-md border text-sm font-medium transition-colors ${type === "email" ? "bg-primary/10 border-primary text-primary" : "border-input text-muted-foreground hover:bg-muted"}`}
              >
                <Mail className="w-3.5 h-3.5" /> Email
              </button>
            </div>
          </div>

          {type === "sms" && (
            <div>
              <Label>Phone Number *</Label>
              <Input className="mt-1.5" placeholder="+1 (555) 000-0000" value={phone} onChange={e => setPhone(e.target.value)} />
            </div>
          )}
          {type === "email" && (
            <div>
              <Label>Email Address *</Label>
              <Input className="mt-1.5" type="email" placeholder="contact@example.com" value={email} onChange={e => setEmail(e.target.value)} />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={isReadOnly || !canSubmit || saving}
            onClick={() => { if (!isReadOnly) handleCreate(); }}
            title={isReadOnly ? READ_ONLY_MESSAGE : undefined}
          >
            {saving ? "Creating…" : "Start Conversation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}