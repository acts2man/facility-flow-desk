import React, { useState, useRef, useMemo, useEffect } from "react";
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
import { createTicket, notifySupport, uploadTicketAttachment } from "./supportApi";
import AttachmentPicker from "./AttachmentPicker";
import TicketIntakeFields from "./TicketIntakeFields";
import {
  validateIntake,
  renderIntakeDescription,
  buildIntakeRecord,
  suggestCategory,
  prefillWhere,
} from "@/lib/ticketIntake";

export default function NewTicketForm() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();

  const [category, setCategory] = useState("");
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [subject, setSubject] = useState("");
  const [requestType, setRequestType] = useState("");
  const [answers, setAnswers] = useState({});
  const [touched, setTouched] = useState({});
  const [showAllProblems, setShowAllProblems] = useState(false);
  const [extra, setExtra] = useState("");
  const [priority, setPriority] = useState("normal");
  const [submitting, setSubmitting] = useState(false);
  const pickerRef = useRef(null);

  // Prefill "where" from the page the reporter came from. Best-effort: an
  // unrecognised path leaves the box empty rather than guessing, and the
  // reporter can always correct it.
  useEffect(() => {
    const guess = prefillWhere(typeof document !== "undefined" ? document.referrer : "");
    if (guess) setAnswers((prev) => (prev.where ? prev : { ...prev, where: guess }));
  }, []);

  const validation = useMemo(
    () => validateIntake({ requestType, answers }),
    [requestType, answers]
  );

  // Category follows the request type and the named screen until the reporter
  // sets it themselves, after which it is theirs.
  useEffect(() => {
    if (categoryTouched) return;
    const guess = suggestCategory({ requestType, where: answers.where });
    if (guess) setCategory(guess);
  }, [requestType, answers.where, categoryTouched]);

  const canSubmit = subject.trim().length > 0 && validation.ok && !submitting;

  const handleAnswerChange = (id, value) => setAnswers((prev) => ({ ...prev, [id]: value }));
  const handleAnswerBlur = (id) => setTouched((prev) => ({ ...prev, [id]: true }));

  const handleRequestTypeChange = (value) => {
    // A different kind of request asks different questions; keep only the
    // answers the new set still asks for, so a switch never smuggles a stale
    // answer into the description.
    setRequestType(value);
    setAnswers((prev) => (prev.where ? { where: prev.where } : {}));
    setTouched({});
    setShowAllProblems(false);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!subject.trim()) {
      toast({ title: "Subject is required", variant: "destructive" });
      return;
    }
    if (!validation.ok) {
      setShowAllProblems(true);
      toast({
        title: "A few more answers needed",
        description: validation.summary,
        variant: "destructive",
      });
      return;
    }

    setSubmitting(true);
    try {
      const { ticket, openingMessageError } = await createTicket({
        user,
        category,
        subject: subject.trim(),
        description: renderIntakeDescription({ requestType, answers, extra }),
        intake: buildIntakeRecord({ requestType, answers, extra }),
        priority,
        role: functionalRole,
      });

      // Fire-and-forget: notify managers of the new ticket. Never awaited,
      // never blocks routing, never surfaces errors — the ticket is already
      // created at this point.
      notifySupport("manager_new_ticket", ticket.id);

      // Upload any pending attachments onto the new ticket (opening files —
      // message_id null). A failed upload never blocks ticket creation; we just
      // surface a small non-blocking warning.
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
          A few short questions first. They are what makes it possible to diagnose and fix the
          problem without coming back to you for a second and third round of detail.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={handleSubmit}
          onPaste={(e) => pickerRef.current?.handlePaste(e)}
          className="space-y-5"
        >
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

          <TicketIntakeFields
            requestType={requestType}
            answers={answers}
            validation={validation}
            showAllProblems={showAllProblems}
            touched={touched}
            onRequestTypeChange={handleRequestTypeChange}
            onAnswerChange={handleAnswerChange}
            onAnswerBlur={handleAnswerBlur}
            disabled={submitting}
          />

          <div className="space-y-2">
            <Label htmlFor="ticket-extra">
              Anything else <span className="text-muted-foreground font-normal">(optional)</span>
            </Label>
            <Textarea
              id="ticket-extra"
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              placeholder="Anything the questions above didn't cover."
              rows={3}
              disabled={submitting}
            />
          </div>

          <div className="space-y-2">
            <Label>Attachments</Label>
            <p className="text-xs text-muted-foreground">
              A screenshot of the error is worth a paragraph. Please crop out anything private.
            </p>
            <AttachmentPicker
              ref={pickerRef}
              disabled={submitting}
              onReject={(msg) => toast({ title: "Attachment skipped", description: msg, variant: "destructive" })}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="ticket-category">Category</Label>
              <Select
                value={category}
                onValueChange={(v) => {
                  setCategoryTouched(true);
                  setCategory(v);
                }}
              >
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
              <Label htmlFor="ticket-priority">Priority</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger id="ticket-priority">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TICKET_PRIORITIES.map((p) => (
                    <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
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
