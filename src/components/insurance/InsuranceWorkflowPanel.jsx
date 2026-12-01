import React, { useState, useMemo, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { makeUserVisibility } from "@/lib/userVisibility";
import {
  Phone, Voicemail, PhoneIncoming, FileText, Paperclip, Hash,
  StickyNote, UserCog, CheckCircle2, XCircle, Clock,
} from "lucide-react";
import { format } from "date-fns";
import StorageLink from "@/components/ui/StorageLink";
import {
  SETUP_STATUSES, RENEWAL_STATUSES, ACTIVITY_TYPE_META,
  statusLabel, relativeDays, TERMINAL_STATUSES,
  defaultFollowUpDate, formatPhoneNumber,
} from "./insuranceWorkflowConstants";

/**
 * InsuranceWorkflowPanel — drives a Setup or Renewal workflow.
 *
 * Props:
 *   workflow      — InsuranceWorkflow record
 *   policy        — InsurancePolicy record (or null for net-new setup)
 *   resident      — Resident record
 *   onClose       — () => void
 *   onCompleted   — optional callback after Mark as Active / Renewed / Cancel
 */
export default function InsuranceWorkflowPanel({ workflow: workflowProp, policy, resident, onClose, onCompleted }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();

  // Always read live workflow from the cache so writes (follow_up_date,
  // status, last_activity_at, completed_at) re-render the panel without
  // requiring a close/reopen. Falls back to the prop while the first
  // refetch is in flight.
  const { data: workflowLive } = useQuery({
    queryKey: ["insurance-workflow", workflowProp.id],
    queryFn: () => base44.entities.InsuranceWorkflow.get(workflowProp.id),
    initialData: workflowProp,
  });
  const workflow = workflowLive || workflowProp;

  const [statusDraft, setStatusDraft] = useState(workflow.current_status);
  // Keep the dropdown in sync when current_status changes externally
  // (e.g. accepting the post-voicemail suggestion).
  useEffect(() => { setStatusDraft(workflow.current_status); }, [workflow.current_status]);
  const [customStatusNote, setCustomStatusNote] = useState(workflow.custom_status_note || "");
  const [noteDialog, setNoteDialog] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [caseDialog, setCaseDialog] = useState(false);
  const [caseNumber, setCaseNumber] = useState("");
  const [reassignDialog, setReassignDialog] = useState(false);
  const [reassignTo, setReassignTo] = useState("");
  const [completeDialog, setCompleteDialog] = useState(false);
  const [completeForm, setCompleteForm] = useState({});
  const [cancelDialog, setCancelDialog] = useState(false);
  const [cancelReason, setCancelReason] = useState("");

  // Call/voicemail logging modal state
  const [callDialog, setCallDialog] = useState(null); // null | "call_placed" | "voicemail_left"
  const [callPhone, setCallPhone] = useState("");
  const [callFollowUp, setCallFollowUp] = useState("");
  const [callNotes, setCallNotes] = useState("");

  // Inline status-suggestion banner shown after saving a voicemail.
  const [suggestStatus, setSuggestStatus] = useState(null); // { to: "call_placed_awaiting_callback" } | null

  const statusOptions = workflow.workflow_type === "setup" ? SETUP_STATUSES : RENEWAL_STATUSES;
  const isTerminal = TERMINAL_STATUSES.has(workflow.current_status) || !!workflow.completed_at;

  const { data: activities = [] } = useQuery({
    queryKey: ["insurance-workflow-activities", workflow.id],
    queryFn: () => base44.entities.InsuranceWorkflowActivity.filter(
      { workflow_id: workflow.id }, "-created_date", 200
    ),
  });

  const { data: users = [] } = useQuery({
    queryKey: ["users-active"],
    queryFn: () => base44.entities.User.list(),
  });
  // userMap stays built off the UNFILTERED list so any past assignee still
  // resolves by name (attribution is never hidden).
  const userMap = useMemo(() => Object.fromEntries(users.map(u => [u.id, u])), [users]);

  // functional_assignment → case-insensitive role join, to hide system users
  // (app_manager / it_department) from the reassign picker below.
  const { data: functionalAssignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: () => base44.entities.FunctionalAssignment.list().catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  const vis = useMemo(() => makeUserVisibility(functionalAssignments), [functionalAssignments]);
  // Reassign-picker options: active users, minus system users.
  const reassignableUsers = useMemo(
    () => vis.visibleUsers(users.filter(u => u.is_active !== false)),
    [vis, users],
  );

  const daysInProgress = useMemo(() => {
    if (!workflow.started_at) return 0;
    return Math.floor((Date.now() - new Date(workflow.started_at).getTime()) / 86400000);
  }, [workflow.started_at]);

  // ── Mutations ──────────────────────────────────────────────────────────────

  const logActivity = useMutation({
    mutationFn: async (payload) => {
      const { workflowPatch, ...activityPayload } = payload;
      const activity = await base44.entities.InsuranceWorkflowActivity.create({
        workflow_id: workflow.id,
        ...activityPayload,
      });
      await base44.entities.InsuranceWorkflow.update(workflow.id, {
        last_activity_at: new Date().toISOString(),
        ...(workflowPatch || {}),
      });
      return activity;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-workflow-activities", workflow.id] });
      qc.invalidateQueries({ queryKey: ["insurance-workflow", workflow.id] });
      qc.invalidateQueries({ queryKey: ["insurance-workflows", workflow.resident_id] });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ newStatus, note }) => {
      const updates = {
        current_status: newStatus,
        custom_status_note: newStatus === "other" ? (note || customStatusNote || "") : "",
      };
      await base44.entities.InsuranceWorkflow.update(workflow.id, updates);
      await base44.entities.InsuranceWorkflowActivity.create({
        workflow_id: workflow.id,
        activity_type: "status_change",
        notes: note || undefined,
        metadata: { from_status: workflow.current_status, to_status: newStatus },
      });
      await base44.entities.InsuranceWorkflow.update(workflow.id, {
        last_activity_at: new Date().toISOString(),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-workflow-activities", workflow.id] });
      qc.invalidateQueries({ queryKey: ["insurance-workflow", workflow.id] });
      qc.invalidateQueries({ queryKey: ["insurance-workflows", workflow.resident_id] });
      toast({ title: "Status updated" });
    },
  });

  const reassignMutation = useMutation({
    mutationFn: async (toUserId) => {
      await base44.entities.InsuranceWorkflow.update(workflow.id, { assigned_to: toUserId });
      await base44.entities.InsuranceWorkflowActivity.create({
        workflow_id: workflow.id,
        activity_type: "reassignment",
        metadata: { from_user_id: workflow.assigned_to, to_user_id: toUserId },
      });
      await base44.entities.InsuranceWorkflow.update(workflow.id, {
        last_activity_at: new Date().toISOString(),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-workflow", workflow.id] });
      qc.invalidateQueries({ queryKey: ["insurance-workflow-activities", workflow.id] });
      qc.invalidateQueries({ queryKey: ["insurance-workflows", workflow.resident_id] });
      setReassignDialog(false);
      toast({ title: "Workflow reassigned" });
    },
  });

  const completeMutation = useMutation({
    mutationFn: async (form) => {
      const now = new Date().toISOString();
      if (workflow.workflow_type === "setup") {
        // Create or update the InsurancePolicy
        const policyPayload = {
          resident_id: workflow.resident_id,
          policy_name: form.policy_name || policy?.policy_name || "Other",
          policy_name_custom: form.policy_name_custom || undefined,
          policy_number: form.policy_number || undefined,
          case_number: workflow.case_number || form.case_number || undefined,
          insurance_start_date: form.effective_date || undefined,
          insurance_expiration_date: form.expiration_date || undefined,
          status: "active",
        };
        let policyId = workflow.policy_id;
        if (policyId) {
          await base44.entities.InsurancePolicy.update(policyId, policyPayload);
        } else {
          const created = await base44.entities.InsurancePolicy.create(policyPayload);
          policyId = created.id;
        }
        await base44.entities.InsuranceWorkflow.update(workflow.id, {
          policy_id: policyId,
          current_status: "active",
          completed_at: now,
          outcome: "completed",
          last_activity_at: now,
        });
      } else {
        // Renewal — update the existing policy's expiration_date + status
        if (policy?.id) {
          await base44.entities.InsurancePolicy.update(policy.id, {
            insurance_expiration_date: form.expiration_date,
            status: "renewed",
          });
        }
        await base44.entities.InsuranceWorkflow.update(workflow.id, {
          current_status: "renewed",
          completed_at: now,
          outcome: "completed",
          last_activity_at: now,
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-policies", workflow.resident_id] });
      qc.invalidateQueries({ queryKey: ["insurance-workflows", workflow.resident_id] });
      qc.invalidateQueries({ queryKey: ["insurance-workflow", workflow.id] });
      toast({ title: workflow.workflow_type === "setup" ? "Policy activated" : "Policy renewed" });
      onCompleted?.();
      onClose?.();
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const cancelMutation = useMutation({
    mutationFn: async (reason) => {
      const now = new Date().toISOString();
      await base44.entities.InsuranceWorkflow.update(workflow.id, {
        completed_at: now,
        outcome: "cancelled",
        cancellation_reason: reason || "",
        last_activity_at: now,
      });
      await base44.entities.InsuranceWorkflowActivity.create({
        workflow_id: workflow.id,
        activity_type: "custom_note",
        notes: `Workflow cancelled: ${reason || "(no reason)"}`,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-workflows", workflow.resident_id] });
      qc.invalidateQueries({ queryKey: ["insurance-workflow", workflow.id] });
      toast({ title: "Workflow cancelled" });
      onCompleted?.();
      onClose?.();
    },
  });

  // ── Quick action handlers ──────────────────────────────────────────────────

  const quickAction = (activity_type, extra = {}) => {
    logActivity.mutate({ activity_type, ...extra });
  };

  const openCallDialog = (activity_type) => {
    setCallDialog(activity_type);
    setCallPhone("");
    setCallFollowUp(defaultFollowUpDate(activity_type));
    setCallNotes("");
    setSuggestStatus(null);
  };

  const handleSaveCall = () => {
    if (!callDialog) return;
    const phoneDigits = callPhone.replace(/\D/g, "");
    if (phoneDigits.length < 10 || !callFollowUp) return;
    const formatted = formatPhoneNumber(phoneDigits);
    logActivity.mutate(
      {
        activity_type: callDialog,
        phone_number_called: formatted,
        notes: callNotes.trim() || undefined,
        workflowPatch: { follow_up_date: callFollowUp, follow_up_set_at: new Date().toISOString() },
      },
      {
        onSuccess: () => {
          const wasVoicemail = callDialog === "voicemail_left";
          setCallDialog(null);
          // Suggest status change after voicemail (only if status is not already
          // the suggested one and the workflow has the option).
          if (
            wasVoicemail &&
            workflow.current_status !== "call_placed_awaiting_callback" &&
            statusOptions.some(s => s.value === "call_placed_awaiting_callback") &&
            !isTerminal
          ) {
            setSuggestStatus({ to: "call_placed_awaiting_callback" });
          }
          toast({ title: "Activity logged" });
        },
      }
    );
  };

  const acceptStatusSuggestion = () => {
    if (!suggestStatus) return;
    updateStatus.mutate({ newStatus: suggestStatus.to });
    setStatusDraft(suggestStatus.to);
    setSuggestStatus(null);
  };

  const handleMC382 = () => {
    // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
    const today = new Date().toISOString().slice(0, 10);
    base44.entities.InsuranceWorkflow.update(workflow.id, {
      mc382_submitted_date: today,
      current_status: "mc382_submitted",
      last_activity_at: new Date().toISOString(),
    }).then(() => {
      base44.entities.InsuranceWorkflowActivity.create({
        workflow_id: workflow.id,
        activity_type: "mc382_submitted",
        notes: `MC 382 submitted on ${today}`,
      }).then(() => {
        qc.invalidateQueries({ queryKey: ["insurance-workflow-activities", workflow.id] });
        qc.invalidateQueries({ queryKey: ["insurance-workflow", workflow.id] });
        qc.invalidateQueries({ queryKey: ["insurance-workflows", workflow.resident_id] });
        toast({ title: "MC 382 submission logged" });
      });
    });
  };

  const handleCaseNumber = async () => {
    if (!caseNumber.trim()) return;
    // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
    const today = new Date().toISOString().slice(0, 10);
    await base44.entities.InsuranceWorkflow.update(workflow.id, {
      case_number: caseNumber.trim(),
      case_number_received_date: today,
      current_status: "case_number_received",
      last_activity_at: new Date().toISOString(),
    });
    await base44.entities.InsuranceWorkflowActivity.create({
      workflow_id: workflow.id,
      activity_type: "case_number_received",
      notes: `Case number: ${caseNumber.trim()}`,
    });
    qc.invalidateQueries({ queryKey: ["insurance-workflow-activities", workflow.id] });
    qc.invalidateQueries({ queryKey: ["insurance-workflow", workflow.id] });
    qc.invalidateQueries({ queryKey: ["insurance-workflows", workflow.resident_id] });
    setCaseDialog(false);
    setCaseNumber("");
    toast({ title: "Case number recorded" });
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const isSetup = workflow.workflow_type === "setup";

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-start justify-between border-b pb-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base font-semibold">
              {resident?.first_name} {resident?.last_name}
            </h3>
            <Badge variant="outline">
              {isSetup ? "Setup" : "Renewal"}
            </Badge>
            {isTerminal && (
              <Badge className="bg-emerald-100 text-emerald-700">
                <CheckCircle2 className="w-3 h-3 mr-1" />
                {workflow.outcome === "cancelled" ? "Cancelled" : "Completed"}
              </Badge>
            )}
            {!isTerminal && workflow.follow_up_date && (() => {
              const dueMs = new Date(workflow.follow_up_date + "T23:59:59").getTime();
              const overdue = dueMs < Date.now();
              return (
                <Badge className={overdue
                  ? "bg-red-100 text-red-700 border-red-200"
                  : "bg-slate-100 text-slate-700 border-slate-200"}>
                  <Clock className="w-3 h-3 mr-1" />
                  Follow up: {format(new Date(workflow.follow_up_date + "T12:00:00"), "EEE MMM d")}
                  {overdue && " (overdue)"}
                </Badge>
              );
            })()}
          </div>
          <p className="text-sm text-muted-foreground">
            {policy ? (policy.policy_name === "Other" ? policy.policy_name_custom : policy.policy_name) : "New Setup"}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
      </div>

      {/* Status section */}
      <div className="bg-muted/30 p-3 rounded-md space-y-2">
        <Label className="text-xs">Current Status</Label>
        <div className="flex items-center gap-2">
          <Select
            value={statusDraft}
            onValueChange={(v) => setStatusDraft(v)}
            disabled={isTerminal}
          >
            <SelectTrigger className="flex-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {statusOptions.map(s => (
                <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {statusDraft !== workflow.current_status && (
            <Button size="sm" onClick={() => updateStatus.mutate({ newStatus: statusDraft, note: customStatusNote })}>
              Update
            </Button>
          )}
        </div>
        {statusDraft === "other" && (
          <Textarea
            placeholder="Describe the status..."
            value={customStatusNote}
            onChange={(e) => setCustomStatusNote(e.target.value)}
            className="min-h-[60px]"
          />
        )}
      </div>

      {/* Inline status suggestion (post-voicemail) — auto-hides if status
          already matches the suggestion. */}
      {suggestStatus && !isTerminal && workflow.current_status !== suggestStatus.to && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm">
          <span>
            Update status to <strong>'Awaiting Callback'</strong>?
          </span>
          <div className="flex gap-1">
            <Button size="sm" onClick={acceptStatusSuggestion}>Confirm</Button>
            <Button size="sm" variant="ghost" onClick={() => setSuggestStatus(null)}>×</Button>
          </div>
        </div>
      )}

      {/* Quick actions */}
      {!isTerminal && (
        <div className="space-y-2">
          <Label className="text-xs">Quick Actions</Label>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => openCallDialog("call_placed")}>
              <Phone className="w-3.5 h-3.5 mr-1" />Logged Call
            </Button>
            <Button size="sm" variant="outline" onClick={() => openCallDialog("voicemail_left")}>
              <Voicemail className="w-3.5 h-3.5 mr-1" />Left Voicemail
            </Button>
            <Button size="sm" variant="outline" onClick={() => quickAction("callback_received")}>
              <PhoneIncoming className="w-3.5 h-3.5 mr-1" />Received Callback
            </Button>
            {isSetup && (
              <Button size="sm" variant="outline" onClick={handleMC382}>
                <FileText className="w-3.5 h-3.5 mr-1" />Submitted MC 382
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => quickAction("documents_submitted")}>
              <Paperclip className="w-3.5 h-3.5 mr-1" />Submitted Documents
            </Button>
            {isSetup && (
              <Button size="sm" variant="outline" onClick={() => setCaseDialog(true)}>
                <Hash className="w-3.5 h-3.5 mr-1" />Received Case Number
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setNoteDialog(true)}>
              <StickyNote className="w-3.5 h-3.5 mr-1" />Add Custom Note
            </Button>
          </div>
        </div>
      )}

      {/* Metadata sidebar */}
      <div className="grid grid-cols-2 gap-3 text-sm bg-muted/20 rounded p-3">
        <div>
          <p className="text-xs text-muted-foreground">Started</p>
          <p>{workflow.started_at ? format(new Date(workflow.started_at), "MMM d, yyyy") : "—"}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Days in Progress</p>
          <p>{daysInProgress}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Last Activity</p>
          <p>{relativeDays(workflow.last_activity_at)}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Assigned To</p>
          <div className="flex items-center gap-2">
            <span>{userMap[workflow.assigned_to]?.full_name || "Unassigned"}</span>
            {!isTerminal && (
              <Button size="sm" variant="ghost" className="h-6 px-2"
                      onClick={() => { setReassignTo(workflow.assigned_to || ""); setReassignDialog(true); }}>
                <UserCog className="w-3 h-3" />
              </Button>
            )}
          </div>
        </div>
        {workflow.case_number && (
          <div className="col-span-2">
            <p className="text-xs text-muted-foreground">Case Number</p>
            <p className="font-mono">{workflow.case_number}</p>
          </div>
        )}
      </div>

      {/* Activity timeline */}
      <div className="space-y-2">
        <Label className="text-xs">Activity Timeline</Label>
        <div className="space-y-1.5 max-h-[300px] overflow-y-auto border rounded p-2">
          {activities.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">No activity yet.</p>
          ) : activities.map(a => {
            const meta = ACTIVITY_TYPE_META[a.activity_type] || { label: a.activity_type, icon: "•" };
            const author = userMap[a.created_by]?.full_name || "System";
            return (
              <div key={a.id} className="flex gap-2 text-sm border-b last:border-b-0 pb-1.5">
                <span className="text-base">{meta.icon}</span>
                <div className="flex-1">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{meta.label}</span>
                    <span>·</span>
                    <span>{author}</span>
                    <span>·</span>
                    <span>{a.created_date ? format(new Date(a.created_date), "MMM d, h:mm a") : ""}</span>
                  </div>
                  {a.phone_number_called && (
                    <p className="text-sm">
                      Called <span className="font-mono">{a.phone_number_called}</span>
                      {workflow.follow_up_date && (a.activity_type === "call_placed" || a.activity_type === "voicemail_left") && (
                        <>
                          {" "}— follow up{" "}
                          {format(new Date(workflow.follow_up_date + "T12:00:00"), "EEE MMM d")}
                        </>
                      )}
                    </p>
                  )}
                  {a.notes && <p className="text-sm whitespace-pre-wrap">{a.notes}</p>}
                  {a.metadata?.from_status && (
                    <p className="text-xs text-muted-foreground italic">
                      {statusLabel(a.metadata.from_status)} → {statusLabel(a.metadata.to_status)}
                    </p>
                  )}
                  {a.metadata?.from_user_id && (
                    <p className="text-xs text-muted-foreground italic">
                      {userMap[a.metadata.from_user_id]?.full_name || "—"} → {userMap[a.metadata.to_user_id]?.full_name || "—"}
                    </p>
                  )}
                  {a.attachment_url && (
                    <StorageLink className="text-xs text-primary underline" value={a.attachment_url} target="_blank" rel="noreferrer">View attachment</StorageLink>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Final actions */}
      {!isTerminal && (
        <div className="flex flex-wrap gap-2 pt-2 border-t">
          {isSetup ? (
            <Button onClick={() => setCompleteDialog(true)} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              <CheckCircle2 className="w-4 h-4 mr-1" />Mark as Active
            </Button>
          ) : (
            <Button onClick={() => setCompleteDialog(true)} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              <CheckCircle2 className="w-4 h-4 mr-1" />Mark as Renewed
            </Button>
          )}
          <Button variant="outline" onClick={() => setCancelDialog(true)}>
            <XCircle className="w-4 h-4 mr-1" />Cancel Workflow
          </Button>
        </div>
      )}

      {/* Call / voicemail dialog */}
      <Dialog open={!!callDialog} onOpenChange={(o) => !o && setCallDialog(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {callDialog === "voicemail_left" ? "Left Voicemail" : "Logged Call"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Phone number called *</Label>
              <Input
                inputMode="tel"
                placeholder="(555) 123-4567"
                value={callPhone}
                onChange={(e) => setCallPhone(formatPhoneNumber(e.target.value))}
              />
            </div>
            <div>
              <Label>When should you follow up? *</Label>
              <Input
                type="date"
                value={callFollowUp}
                onChange={(e) => setCallFollowUp(e.target.value)}
                /* eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres */
                min={new Date().toISOString().slice(0, 10)}
              />
            </div>
            <div>
              <Label>Notes (optional)</Label>
              <Textarea
                value={callNotes}
                onChange={(e) => setCallNotes(e.target.value)}
                placeholder="What did you discuss / hear?"
                className="min-h-[80px]"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCallDialog(null)}>Cancel</Button>
            <Button
              onClick={handleSaveCall}
              disabled={
                callPhone.replace(/\D/g, "").length < 10 ||
                !callFollowUp ||
                logActivity.isPending
              }
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Note dialog */}
      <Dialog open={noteDialog} onOpenChange={setNoteDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add Note</DialogTitle></DialogHeader>
          <Textarea value={noteText} onChange={e => setNoteText(e.target.value)} placeholder="What happened?" className="min-h-[120px]" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoteDialog(false)}>Cancel</Button>
            <Button onClick={() => {
              if (!noteText.trim()) return;
              quickAction("custom_note", { notes: noteText.trim() });
              setNoteText("");
              setNoteDialog(false);
            }}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Case number dialog */}
      <Dialog open={caseDialog} onOpenChange={setCaseDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Record Case Number</DialogTitle></DialogHeader>
          <Input value={caseNumber} onChange={e => setCaseNumber(e.target.value)} placeholder="Case number" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setCaseDialog(false)}>Cancel</Button>
            <Button onClick={handleCaseNumber} disabled={!caseNumber.trim()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reassign dialog */}
      <Dialog open={reassignDialog} onOpenChange={setReassignDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Reassign Workflow</DialogTitle></DialogHeader>
          <Select value={reassignTo} onValueChange={setReassignTo}>
            <SelectTrigger><SelectValue placeholder="Select user..." /></SelectTrigger>
            <SelectContent>
              {reassignableUsers.map(u => (
                <SelectItem key={u.id} value={u.id}>{u.full_name || u.email}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReassignDialog(false)}>Cancel</Button>
            <Button onClick={() => reassignMutation.mutate(reassignTo)} disabled={!reassignTo || reassignTo === workflow.assigned_to}>
              Reassign
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Complete dialog */}
      <Dialog open={completeDialog} onOpenChange={setCompleteDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{isSetup ? "Mark as Active" : "Mark as Renewed"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {isSetup && (
              <>
                <div>
                  <Label>Effective Date *</Label>
                  <Input type="date" value={completeForm.effective_date || ""}
                    onChange={e => setCompleteForm(f => ({ ...f, effective_date: e.target.value }))} />
                </div>
                {!policy && (
                  <div>
                    <Label>Policy Number / CIN</Label>
                    <Input value={completeForm.policy_number || ""}
                      onChange={e => setCompleteForm(f => ({ ...f, policy_number: e.target.value }))} />
                  </div>
                )}
                {!workflow.case_number && (
                  <div>
                    <Label>Case Number</Label>
                    <Input value={completeForm.case_number || ""}
                      onChange={e => setCompleteForm(f => ({ ...f, case_number: e.target.value }))} />
                  </div>
                )}
              </>
            )}
            <div>
              <Label>{isSetup ? "Expiration Date *" : "New Expiration Date *"}</Label>
              <Input type="date" value={completeForm.expiration_date || ""}
                onChange={e => setCompleteForm(f => ({ ...f, expiration_date: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCompleteDialog(false)}>Cancel</Button>
            <Button onClick={() => completeMutation.mutate(completeForm)}
                    disabled={!completeForm.expiration_date || (isSetup && !completeForm.effective_date)}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white">
              {isSetup ? "Activate" : "Confirm Renewal"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel dialog */}
      <Dialog open={cancelDialog} onOpenChange={setCancelDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Cancel Workflow</DialogTitle></DialogHeader>
          <Textarea placeholder="Reason for cancellation..." value={cancelReason}
                    onChange={e => setCancelReason(e.target.value)} className="min-h-[80px]" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelDialog(false)}>Back</Button>
            <Button variant="destructive" onClick={() => cancelMutation.mutate(cancelReason)}>
              Cancel Workflow
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}