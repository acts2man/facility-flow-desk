import React, { useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, LifeBuoy } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { TICKET_CATEGORIES, TICKET_PRIORITIES } from "./supportConstants";
import { createTicket, notifySupport, triggerAiTriage, uploadTicketAttachment } from "./supportApi";
import AttachmentPicker from "./AttachmentPicker";
import ComposeToolbar from "./ComposeToolbar";

export default function NewTicketForm() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();

  const [category, setCategory] = useState("");
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("normal");
  const [submitting, setSubmitting] = useState(false);
  const pickerRef = useRef(null);
  const descriptionRef = useRef(null);

  const canSubmit = subject.trim().length > 0 && !submitting;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!subject.trim()) {
      toast({ title: "Subject is required", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const { ticket, openingMessageError } = await createTicket({
        user,
        category,
        subject: subject.trim(),
        description: description.trim(),
        priority,
        role: functionalRole,
      });

      // Fire-and-forget: notify managers of the new ticket. Never awaited,
      // never blocks routing, never surfaces errors — the ticket is already
      // created at this point.
      notifySupport("manager_new_ticket", ticket.id);

      // Upload any pending attachments onto the new ticket (opening files —
      // message_id null). A failed upload never blocks ticket creation; we just
      // surface a small non-blocking warning. Done BEFORE triggerAiTriage.
      const pendingFiles = pickerRef.current?.getFiles?.() || [];
      let attachFailures = 0;
      for (const file of pendingFiles) {
        try {
          await uploadTicketAttachment({ ticketId: ticket.id, file });
        } catch {
          attachFailures += 1;
        }
      }
      if (attachFailures > 0) {
        toast({
          title: "Some attachments didn't upload",
          description: `${attachFailures} file${attachFailures === 1 ? "" : "s"} couldn't be attached, but your ticket was created.`,
          variant: "destructive",
        });
      }

      // Fire-and-forget: kick off AI triage on the new ticket. Runs ~15-40s
      // server-side and writes ai_diagnosis. Deliberately NOT awaited and fully
      // swallowed (triggerAiTriage never throws) — the ticket save is already
      // done and must complete regardless of triage outcome.
      triggerAiTriage(ticket.id);

      if (openingMessageError) {
        // Ticket was created; the thread's first message failed. Let the user
        // know but still route them in — support staff can see the ticket.
        toast({
          title: `Ticket ${ticket.ticket_number || "created"}`,
          description: "Ticket created, but the opening message couldn't be saved. You can add it as a reply.",
          variant: "destructive",
        });
      } else {
        toast({
          title: `Ticket ${ticket.ticket_number || "created"} submitted`,
          description: "We've received your request and will follow up shortly.",
        });
      }
      navigate(`/support/${ticket.id}`);
    } catch (err) {
      toast({
        title: "Couldn't submit ticket",
        description: err?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <LifeBuoy className="w-5 h-5 text-primary" />
          Open a Support Ticket
        </CardTitle>
        <CardDescription>
          Tell us what's going on. Include as much detail as you can — the more context, the faster we can help.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={handleSubmit}
          onPaste={(e) => pickerRef.current?.handlePaste(e)}
          className="space-y-5"
        >
          <div className="space-y-2">
            <Label htmlFor="ticket-category">Category</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger id="ticket-category">
                <SelectValue placeholder="Select a category" />
              </SelectTrigger>
              <SelectContent>
                {TICKET_CATEGORIES.map((c) => (
                  <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="ticket-subject">
              Subject <span className="text-destructive">*</span>
            </Label>
            <Input
              id="ticket-subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Short summary of the issue"
              maxLength={200}
              required
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="ticket-description">Description</Label>
            <Textarea
              ref={descriptionRef}
              id="ticket-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What happened? What did you expect? Steps to reproduce, resident/invoice numbers, etc."
              rows={6}
            />
            <div className="flex items-center justify-between">
              <ComposeToolbar
                textareaRef={descriptionRef}
                value={description}
                onChange={setDescription}
                disabled={submitting}
              />
              <span className="text-[11px] text-muted-foreground">Markdown supported — **bold**, *italic*</span>
            </div>
          </div>

          <div className="space-y-2">
            <Label>Attachments</Label>
            <AttachmentPicker
              ref={pickerRef}
              disabled={submitting}
              onReject={(msg) => toast({ title: "Attachment skipped", description: msg, variant: "destructive" })}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="ticket-priority">Priority</Label>
            <Select value={priority} onValueChange={setPriority}>
              <SelectTrigger id="ticket-priority" className="sm:w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TICKET_PRIORITIES.map((p) => (
                  <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex justify-end pt-2">
            <Button type="submit" disabled={!canSubmit}>
              {submitting && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Submit Ticket
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
