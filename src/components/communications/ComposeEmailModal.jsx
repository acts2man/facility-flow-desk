import React, { useState, useEffect, useMemo, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Send, X, Paperclip, Image as ImageIcon, Sparkles, Maximize2, Minimize2, ExternalLink } from "lucide-react";
import ExternalWindowPortal from "./workspace/ExternalWindowPortal";
import { useToast } from "@/components/ui/use-toast";
import { useAuth, useReadOnlyMode } from "@/lib/AuthContext";
import { READ_ONLY_MESSAGE } from "@/components/ReadOnlyTooltip";
import { getDepartmentEmailConfig, DEPARTMENT_EMAIL_CONFIG } from "@/lib/departmentEmailConfig";
import { resolveLlcSenderIdentity, buildLlcSignatureHtml, WORKFORCE_DEPARTMENT_KEY } from "@/lib/llcSenders";
import { mailboxSignatureHtml, signatureBlockHtml, findSignatureElement, swapSignature } from "@/lib/mailboxSignatures";
import { useDraftAutoSave } from "@/lib/useDraftAutoSave";
import { readComposeExpanded, writeComposeExpanded } from "@/lib/composeWindowSize";
import { assertCrmSendOk } from "@/lib/crmSendResult";
import { uploadCommunicationAttachment } from "@/lib/supabaseStorageClient";
import RecipientAutocomplete from "./RecipientAutocomplete";
import SaveAsContactOptions from "./SaveAsContactOptions";
import { useSaveAsContact } from "@/hooks/useSaveAsContact";
import ProtectedEmailToggle from "./ProtectedEmailToggle";
import { useSecureEmailMode } from "@/hooks/useSecureEmailMode";
import { protectedState } from "@/lib/secureEmail";
import { cleanAddressList, normalizeEmail, describeSaveResult } from "@/lib/emailRecipients";
import { sanitizeOutgoingEmailHtml } from "@/lib/emailHtmlColors";
import RichTextToolbar from "./composer/RichTextToolbar";
import AttachmentPreviewList from "./composer/AttachmentPreviewList";
import { signLinksForServerFetch } from "@/lib/storageUrls";

export default function ComposeEmailModal({
  open,
  onClose,
  // Active inbox context — drives the default From address.
  activeInboxType,         // "personal" | "team" | "individual" | "contacts" | "internal" | "llc"
  activeDepartmentKey,     // dept key when activeInboxType === "team"
  activeUser,              // the user whose inbox is selected when activeInboxType === "individual"
  // LLC "timesheet" inbox context — set when activeInboxType === "llc". The
  // outbound identity is LOCKED to this LLC's sender; sending is disabled if
  // the sender row is incomplete (never fall back to a shared/default sender).
  activeLlcId = null,
  activeLlcSender = null,
  // Multi-dept users belong to several departments at once. Every one of
  // those should appear in the From dropdown so they can switch identity
  // without leaving the compose modal. Active dept stays first/default.
  extraDepartmentKeys = [],
  // Legacy props retained for backwards compat with callers that haven't
  // migrated to the active-inbox API yet.
  departmentKey,
  inboxType,
  assignedTo,
  // Optional. When the modal is opened from the Drafts folder for a
  // standalone draft (thread_id is empty), the parent passes the draft
  // record so the modal can prefill from it and continue editing that
  // same row. `null` = a fresh Compose; do NOT auto-load any draft.
  initialDraft = null,
  // Scoped comms theme class so the (portal-free) fixed overlay re-themes to
  // match the inbox instead of rendering with the global light palette.
  themeClass = "",
  // The current user's saved email signature (HTML). Used only when the From
  // address is a personal mailbox without a mailbox signature (see
  // src/lib/mailboxSignatures.js). Seeded into FRESH new emails only —
  // restored drafts already contain it.
  signatureHtml = "",
}) {
  const { user, actualUser, functionalRole } = useAuth();
  const isReadOnly = useReadOnlyMode();
  const { toast } = useToast();
  const qc = useQueryClient();
  const editorRef = useRef(null);
  const fileInputRef = useRef(null);
  // Separate "insert image" input so the picker filters to images only
  // — same handleFileSelect on change so the upload + preview flow is
  // unified.
  const imageInputRef = useRef(null);

  // Resolve effective active inbox — prefer explicit active props, fall back
  // to the legacy ones so call sites that haven't been updated still behave
  // sensibly.
  const effectiveInboxType = activeInboxType
    || (inboxType === "team" ? "team" : "personal");
  const effectiveDepartmentKey = activeDepartmentKey || departmentKey || null;

  const deptConfig = effectiveDepartmentKey ? getDepartmentEmailConfig(effectiveDepartmentKey) : null;
  const isLlcInbox = effectiveInboxType === "llc";
  const llcIdentity = isLlcInbox ? resolveLlcSenderIdentity(activeLlcSender) : null;
  const userPersonalFrom = user?.inbox_email || "";
  const userDisplayName = `${user?.first_name || ""} ${user?.last_name || ""}`.trim() || user?.email || "Sacramento Senior Care";

  const activeUserFrom = activeUser?.inbox_email || "";
  const activeUserName = activeUser
    ? (`${activeUser.first_name || ""} ${activeUser.last_name || ""}`.trim() || activeUser.email)
    : "";

  // The CRITICAL ordering rule: the option matching the currently-selected
  // inbox must be FIRST in the list, because the default selected From is
  // `fromOptions[0]`. Previously the user's personal inbox was always first,
  // so opening Compose from a Department view defaulted to the user's personal
  // From — that's the bug we're fixing.
  const fromOptions = useMemo(() => {
    // LLC inbox: identity is locked to the LLC sender — a single, non-switchable
    // option. Empty email when the sender isn't ready (send stays disabled).
    if (isLlcInbox) {
      return [{ email: llcIdentity?.fromEmail || "", name: llcIdentity?.fromName || "This LLC" }];
    }

    const opts = [];
    const seen = new Set();

    function add(opt) {
      if (!opt || !opt.email) return;
      const key = opt.email.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      opts.push(opt);
    }

    if (effectiveInboxType === "team" && deptConfig?.public_email) {
      add({
        email: deptConfig.public_email,
        name: deptConfig.display_name || deptConfig.department_name || "Sacramento Senior Care",
      });
    } else if (effectiveInboxType === "individual" && activeUserFrom) {
      add({ email: activeUserFrom, name: activeUserName });
    }

    // Always include the current user's personal inbox so they can switch
    // back to sending from themselves regardless of the active view.
    if (userPersonalFrom) {
      add({ email: userPersonalFrom, name: userDisplayName });
    }

    // If the active view is team but we somehow didn't add a dept option
    // (unknown department), still fall back to dept config if available.
    if (deptConfig?.public_email) {
      add({
        email: deptConfig.public_email,
        name: deptConfig.display_name || deptConfig.department_name || "Sacramento Senior Care",
      });
    }

    // Multi-dept user's other departments — appended after the active inbox
    // and personal so the active option remains first/default.
    for (const key of extraDepartmentKeys) {
      const cfg = getDepartmentEmailConfig(key);
      if (cfg?.public_email) {
        add({
          email: cfg.public_email,
          name: cfg.display_name || cfg.department_name || "Sacramento Senior Care",
        });
      }
    }

    if (opts.length === 0) {
      add({ email: "noreply@sacseniorcarecrm.com", name: "Sacramento Senior Care" });
    }
    return opts;
  }, [
    effectiveInboxType, deptConfig?.public_email, deptConfig?.display_name, deptConfig?.department_name,
    activeUserFrom, activeUserName,
    userPersonalFrom, userDisplayName,
    isLlcInbox, llcIdentity?.fromEmail, llcIdentity?.fromName,
    // Stringify so identical arrays don't churn the memo.
    extraDepartmentKeys.join(","),
  ]);

  const [fromEmail, setFromEmail] = useState(fromOptions[0].email);
  const [toEmail, setToEmail] = useState("");
  // Tracks the picked autocomplete record (if any) so the send mutation
  // can pass a contact_name hint to the backend's upsertContactForEmail.
  const [matchedRecipient, setMatchedRecipient] = useState(null);
  const [subject, setSubject] = useState("");
  const [protectedTicked, setProtectedTicked] = useState(false);
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  // "Save as contact" boxes; ticked addresses are saved after a successful send.
  const saveAsContact = useSaveAsContact();
  const [bodyHtml, setBodyHtml] = useState("");
  const [attachments, setAttachments] = useState([]); // [{ name, url, uploading }]
  // Expanded (~1100px x 85vh) window; remembered per user in browser storage.
  // The toggle is hidden below 768px (CSS), so phones are unchanged.
  // Drag-to-move (no dim backdrop, so the inbox stays usable behind) and
  // "open in its own window" for a second screen.
  const [dragPos, setDragPos] = useState(null); // {x,y} top-left, null = centered
  const [poppedOut, setPoppedOut] = useState(false);
  const cardRef = useRef(null);
  const startDrag = (e) => {
    if (poppedOut || e.button !== 0 || e.target.closest("button")) return;
    const rect = cardRef.current?.getBoundingClientRect();
    if (!rect) return;
    const dx = e.clientX - rect.left, dy = e.clientY - rect.top;
    const move = (ev) => {
      const w = rect.width;
      const x = Math.min(Math.max(ev.clientX - dx, 80 - w), window.innerWidth - 80);
      const y = Math.min(Math.max(ev.clientY - dy, 0), window.innerHeight - 40);
      setDragPos({ x, y });
    };
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    e.preventDefault();
  };
  const [expanded, setExpanded] = useState(() => readComposeExpanded(actualUser?.id));
  function toggleExpanded() {
    setExpanded(prev => {
      writeComposeExpanded(actualUser?.id, !prev);
      return !prev;
    });
  }

  const fromName = fromOptions.find(o => o.email === fromEmail)?.name || userDisplayName;

  // Signature tracking for From switches: the address the current signature
  // was built for, and the signature element's innerHTML as we last set it
  // (a mismatch means the user edited it by hand — never overwrite that).
  const sigFromRef = useRef(null);
  const lastAutoSigRef = useRef(null);

  useEffect(() => {
    if (open) {
      saveAsContact.reset();
      setFromEmail(fromOptions[0].email);
      if (initialDraft) {
        setToEmail(initialDraft.to_email || "");
        setSubject(initialDraft.subject || "");
        setProtectedTicked(!!initialDraft.is_protected);
        setCc(initialDraft.cc || "");
        setShowCc(!!initialDraft.cc);
        setBcc(initialDraft.bcc || "");
        setShowBcc(!!initialDraft.bcc);
        const html = initialDraft.body_html || "";
        setBodyHtml(html);
        if (editorRef.current) editorRef.current.innerHTML = html;
      } else {
        setToEmail(""); setSubject(""); setCc(""); setBcc("");
        setProtectedTicked(false);
        setShowCc(false); setShowBcc(false);
        // Fresh new email: seed with the signature (blank line to type above it).
        // LLC inbox mail signs off as the LLC, not the user (TKT-01051).
        // Everything else signs as the From mailbox (mailboxSignatures.js).
        const sig = (isLlcInbox
          ? buildLlcSignatureHtml(llcIdentity)
          : mailboxSignatureHtml(fromOptions[0].email, signatureHtml)).trim();
        const initial = signatureBlockHtml(sig);
        setBodyHtml(initial);
        if (editorRef.current) editorRef.current.innerHTML = initial;
        sigFromRef.current = fromOptions[0].email;
        lastAutoSigRef.current = findSignatureElement(editorRef.current)?.innerHTML ?? null;
      }
      setAttachments([]);
    }
    // initialDraft.id is the resume signal; ignoring fromOptions identity
    // would refire this on every From-list memo recomputation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialDraft?.id]);

  // From switched: swap the signature to the new mailbox's, leaving the
  // typed text alone. Skipped for LLC inboxes (From is locked) and restored
  // drafts (their signature may have been edited before saving).
  useEffect(() => {
    if (!open || isLlcInbox || initialDraft) return;
    if (sigFromRef.current == null || fromEmail === sigFromRef.current) return;
    sigFromRef.current = fromEmail;
    const editor = editorRef.current;
    if (!editor) return;
    const { status, html } = swapSignature(editor, mailboxSignatureHtml(fromEmail, signatureHtml), lastAutoSigRef.current);
    lastAutoSigRef.current = html;
    if (status === "replaced" || status === "inserted") setBodyHtml(editor.innerHTML || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromEmail]);

  // Standalone Compose drafts: thread_id stays empty, recipient/subject/body
  // drive the dirty flag. Auto-save kicks in once the user has actually
  // typed something — an opened-but-untouched Compose never persists.
  const composeIsDirty = open && (
    toEmail.trim().length > 0
    || subject.trim().length > 0
    || bodyHtml.trim().length > 0
    || cc.trim().length > 0
    || bcc.trim().length > 0
    || attachments.length > 0
    || !!initialDraft?.id
  );
  // Protected email. Undefined while the switch is off, so the draft never names a column that may not exist yet.
  const secureMode = useSecureEmailMode(open);
  const protection = protectedState({
    mode: secureMode,
    functionalRole,
    ticked: protectedTicked,
    recipients: [toEmail, cc, bcc].filter(Boolean).join(","),
    conversationProtected: false,
    fromEmail: isLlcInbox ? llcIdentity?.fromEmail : fromEmail,
  });

  const { clearDraft: clearComposeDraft } = useDraftAutoSave({
    enabled: open && !isReadOnly,
    userId: actualUser?.id,
    threadId: "",
    channel: "email",
    initialDraftId: initialDraft?.id || null,
    isDirty: composeIsDirty,
    fields: {
      toEmail, cc, bcc, subject,
      bodyHtml,
      bodyText: "",
      isProtected: secureMode === "off" ? undefined : protectedTicked,
    },
  });

  function handleClose() {
    onClose(null);
  }

  // Run a contentEditable formatting command. Restores focus to the editor and
  // ensures there's a valid selection inside it before invoking execCommand —
  // without this, clicking a toolbar button while the caret is elsewhere
  // (or never placed) silently no-ops because document.execCommand needs a
  // selection that lives inside an editable region.
  function execCmd(cmd, value = null) {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    document.execCommand(cmd, false, value);
    setBodyHtml(editor.innerHTML || "");
  }

  function getPlainText() {
    const div = document.createElement("div");
    div.innerHTML = editorRef.current?.innerHTML || "";
    return div.textContent || div.innerText || "";
  }

  async function handleFileSelect(e) {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    // Reset input so same file can be selected again
    e.target.value = "";

    // For images, generate a client-side blob: URL so AttachmentPreviewList
    // can show a 120px thumbnail immediately while the upload is in flight.
    const placeholders = files.map(f => ({
      name: f.name,
      url: null,
      uploading: true,
      previewUrl: f.type?.startsWith("image/") ? URL.createObjectURL(f) : null,
    }));
    setAttachments(prev => [...prev, ...placeholders]);

    const startIdx = attachments.length;
    await Promise.all(files.map(async (file, i) => {
      try {
        const { file_url } = await uploadCommunicationAttachment(file);
        setAttachments(prev => {
          const next = [...prev];
          // Preserve previewUrl so the thumbnail doesn't flicker mid-upload.
          const prevItem = next[startIdx + i] || {};
          next[startIdx + i] = { ...prevItem, name: file.name, url: file_url, uploading: false };
          return next;
        });
      } catch (err) {
        toast({ title: `Failed to upload ${file.name}`, description: err.message, variant: "destructive" });
        setAttachments(prev => {
          const dropped = prev[startIdx + i];
          if (dropped?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(dropped.previewUrl);
          return prev.filter((_, idx) => idx !== startIdx + i);
        });
      }
    }));
  }

  function removeAttachment(idx) {
    setAttachments(prev => {
      const removed = prev[idx];
      if (removed?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((_, i) => i !== idx);
    });
  }

  const sendMutation = useMutation({
    mutationFn: async () => {
      const toList = cleanAddressList(toEmail);
      const ccList = cleanAddressList(cc);
      const bccList = cleanAddressList(bcc);
      if (!toList) throw new Error("Recipient email is required");
      if (!subject.trim()) throw new Error("Subject is required");
      const plainText = getPlainText();
      if (!plainText.trim()) throw new Error("Message body is required");

      // Hard stop: never send from an LLC inbox with a wrong/blank identity.
      if (isLlcInbox && !llcIdentity?.ready) {
        throw new Error(llcIdentity?.reason || "This LLC inbox cannot send email yet.");
      }

      // Only the copy that leaves the client is cleaned; the editor and drafts are untouched.
      const html = sanitizeOutgoingEmailHtml(editorRef.current?.innerHTML || plainText);
      const attachmentUrls = attachments.filter(a => a.url).map(a => a.url);

      // Derive thread fields from the actual From address — NOT from the
      // active inbox view. A user looking at a department inbox can switch
      // the From dropdown to their personal address; in that case the
      // thread is personal and must NOT carry a department badge (Bug 2).
      const fromLower = (fromEmail || "").toLowerCase().trim();
      const matchedDeptEntry = Object.entries(DEPARTMENT_EMAIL_CONFIG).find(
        ([, cfg]) => (cfg.public_email || "").toLowerCase().trim() === fromLower,
      );

      // LLC inbox composes a workforce/team thread tagged with the LLC id so it
      // files back under the same LLC inbox. Otherwise derive from the From.
      const threadInboxType = isLlcInbox ? "team" : (matchedDeptEntry ? "team" : "personal");
      // Personal threads use the sentinel "personal" (not null) because
      // CommunicationThread.department_key is a required string in the
      // schema. All UI gates the badge on inbox_type === "personal", so
      // the sentinel is invisible.
      const threadDepartmentKey = isLlcInbox
        ? WORKFORCE_DEPARTMENT_KEY
        : (matchedDeptEntry ? matchedDeptEntry[0] : "personal");
      const threadAssignedTo = (isLlcInbox || matchedDeptEntry)
        ? null
        : (activeUser?.inbox_email && activeUser.inbox_email.toLowerCase().trim() === fromLower
            ? (activeUser?.id || activeUser?.email || user?.id || null)
            : (assignedTo || user?.id || user?.email || null));

      console.log(
        "[Compose] from:", fromEmail,
        "→ inbox_type:", threadInboxType,
        "department:", threadDepartmentKey,
        "assigned_to:", threadAssignedTo,
      );

      // The picked suggestion describes the recipient only when it is the
      // one and only address in To.
      const pickedOnly = matchedRecipient && normalizeEmail(toList) === normalizeEmail(matchedRecipient.email)
        ? matchedRecipient
        : null;

      const thread = await base44.entities.CommunicationThread.create({
        inbox_type: threadInboxType,
        department_key: threadDepartmentKey,
        // Tag the LLC so the new thread files back under this LLC inbox.
        department_inbox_id: isLlcInbox ? activeLlcId : undefined,
        source_channel: "email",
        subject: subject.trim(),
        status: "open",
        assigned_to: threadAssignedTo,
        last_message_at: new Date().toISOString(),
        // Recipient identity so the inbox name-resolver can match this thread
        // to a known contact by email (and link the contact panel directly).
        to_email: toList,
        contact_email: toList,
        contact_id: pickedOnly?.source === "communication_contact" ? pickedOnly.id : undefined,
      });

      // Diagnostic: confirm the rich-text HTML actually leaves the client
      // (Bug 2 trace point #1 — see PR description for the full chain).
      console.log("[Compose] sending bodyHtml:", html);
      console.log("[Compose] sending bodyText:", plainText);
      console.log("[Compose] matched recipient:", matchedRecipient);

      // crm-send-messages ALWAYS answers HTTP 200 — a Resend failure comes back
      // as { error } in the body, not as a thrown error — so the resolved
      // invoke is NOT proof the email left. Inspect the result and throw on any
      // failure (or a missing provider id), which routes to onError: the draft
      // is kept, the window stays open, and the real reason is shown. Without
      // this the compose showed "Email sent", deleted the draft, and lost the
      // message on a send that never happened (2026-11-02 incident).
      const sendResult = await base44.functions.invoke("crmSendMessage", {
        type: "email",
        to_email: toList,
        from_email: isLlcInbox ? llcIdentity.fromEmail : fromEmail,
        from_display_name: isLlcInbox ? llcIdentity.fromName : fromName,
        reply_to_email: isLlcInbox ? llcIdentity.replyTo : (deptConfig?.reply_to_email || fromEmail),
        // contact_name feeds the backend's upsertContactForEmail so a fresh
        // CommunicationContact gets a real name instead of just an email.
        contact_name: pickedOnly?.name || undefined,
        conversation_id: thread.id,
        thread_id: thread.id,
        text: plainText.trim(),
        body_html: html,
        subject: subject.trim(),
        cc: ccList || undefined,
        bcc: bccList || undefined,
        protected: protection.on || protectedTicked || undefined,
        attachment_urls: attachmentUrls.length ? await signLinksForServerFetch(attachmentUrls) : undefined,
      });
      assertCrmSendOk(sendResult);

      // Sent. Now save any ticked "Save as contact" addresses (never throws).
      const saveResult = await saveAsContact.saveTicked([toList, ccList, bccList]);
      return { thread, saveResult };
    },
    onSuccess: async ({ thread, saveResult }) => {
      toast({ title: "Email sent" });
      const saved = describeSaveResult(saveResult);
      if (saved) {
        toast({
          title: saved.failed ? "Email sent, contact not saved" : "Contact saved",
          description: saved.description,
          variant: saved.failed ? "destructive" : undefined,
        });
      }
      // Standalone draft is now redundant — delete it before the parent
      // reacts to onClose so the Drafts folder doesn't briefly show a
      // stale entry.
      try { await clearComposeDraft(); } catch { /* drafts list reconciles */ }
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-personal"] });
      qc.invalidateQueries({ queryKey: ["comm-threads-team"] });
      qc.invalidateQueries({ queryKey: ["communication-drafts", actualUser?.id] });
      onClose(thread);
    },
    onError: (err) => toast({ title: "Failed to send", description: err.message, variant: "destructive" }),
  });

  if (!open) return null;

  const fieldStyle = {
    display: "flex", alignItems: "center", gap: "0.5rem",
    padding: "0.5rem 0.75rem",
    borderBottom: "1px solid hsl(var(--border) / 0.5)",
  };
  const labelStyle = {
    fontSize: "0.7rem", fontWeight: "600",
    color: "hsl(var(--muted-foreground))",
    width: "3.5rem", flexShrink: 0,
  };
  const inputStyle = {
    flex: 1, border: "none", background: "transparent",
    fontSize: "0.8125rem", outline: "none",
    color: "hsl(var(--foreground))",
  };
  // Composer footer icon-button (Paperclip / Image / Sparkles). Hover
  // colors are applied via inline onMouseEnter/Leave at the call site so
  // each button can override (the Sparkles button uses a gold hover).
  const composerIconBtnStyle = () => ({
    width: "36px", height: "36px",
    display: "flex", alignItems: "center", justifyContent: "center",
    padding: 0,
    background: "transparent",
    border: "none",
    borderRadius: "0.5rem",
    color: "hsl(var(--muted-foreground))",
    cursor: "pointer",
    transition: "background 120ms ease, color 120ms ease",
  });
  const toggleBtnStyle = (active) => ({
    fontSize: "0.65rem", fontWeight: "600",
    color: active ? "hsl(var(--primary))" : "hsl(var(--muted-foreground))",
    background: "none", border: "none", cursor: "pointer", padding: "0 0.25rem",
  });
  const toolbarBtnStyle = {
    padding: "0.25rem 0.4rem", borderRadius: "0.25rem", border: "none",
    background: "transparent", cursor: "pointer", color: "hsl(var(--muted-foreground))",
    display: "flex", alignItems: "center", justifyContent: "center",
  };

  const windowShell = (content) => poppedOut ? (
    <ExternalWindowPortal
      title="New Email"
      onClosed={() => setPoppedOut(false)}
    >
      <div className={themeClass} style={{ height: "100vh", background: "hsl(var(--background))", display: "flex" }}>
        {content}
      </div>
    </ExternalWindowPortal>
  ) : (
    <div
      className={themeClass}
      style={{
        position: "fixed", inset: 0, zIndex: 9999,
        // No dim backdrop and clicks pass through, so the inbox behind stays usable.
        pointerEvents: "none",
        display: "flex", alignItems: "center", justifyContent: "center",
      }}
    >
      {content}
    </div>
  );

  return windowShell(
      <div
        ref={cardRef}
        className={`compose-modal-card${expanded ? " is-expanded" : ""}`}
        style={{
          background: "hsl(var(--card))",
          borderRadius: "0.75rem",
          border: "1px solid var(--comms-hairline, hsl(var(--border)))",
          boxShadow: "var(--comms-elev, 0 20px 60px rgba(0,0,0,0.25))",
          width: poppedOut ? "100%" : "660px", maxWidth: poppedOut ? "100%" : "95vw",
          maxHeight: poppedOut ? "100vh" : "90vh",
          height: poppedOut ? "100vh" : undefined,
          display: "flex", flexDirection: "column",
          overflow: "hidden",
          pointerEvents: "auto",
          ...(dragPos && !poppedOut ? { position: "fixed", left: dragPos.x, top: dragPos.y } : {}),
        }}
      >
        {/* Ambient sheen — faint luminous edge along the top of the window */}
        <div aria-hidden style={{ height: "1px", flexShrink: 0, background: "var(--comms-ambient)" }} />
        {/* Header (drag here to move the window) */}
        <div onMouseDown={startDrag} title={poppedOut ? undefined : "Drag to move"} style={{
          cursor: poppedOut ? "default" : "move",
          display: "flex", alignItems: "center", justifyContent: "space-between",
          padding: "1rem 1.25rem 0.75rem",
          borderBottom: "1px solid hsl(var(--border))",
          flexShrink: 0,
        }}>
          <h2 style={{ fontSize: "1rem", fontWeight: "700", color: "hsl(var(--foreground))", margin: 0 }}>
            New Email
          </h2>
          <div style={{ display: "flex", alignItems: "center", gap: "0.25rem" }}>
            {!poppedOut && (
              <button
                type="button"
                onClick={() => setPoppedOut(true)}
                title="Open in its own window (for a second screen)"
                aria-label="Open in its own window"
                style={{
                  padding: "0.375rem", borderRadius: "0.375rem", border: "none",
                  background: "transparent", cursor: "pointer",
                  color: "hsl(var(--muted-foreground))", display: "flex", alignItems: "center",
                }}
              >
                <ExternalLink style={{ width: "1rem", height: "1rem" }} />
              </button>
            )}
            <button
              type="button"
              className="compose-expand-btn"
              onClick={toggleExpanded}
              title={expanded ? "Restore size" : "Expand"}
              aria-label={expanded ? "Restore window size" : "Expand window"}
              aria-pressed={expanded}
              style={{
                padding: "0.375rem", borderRadius: "0.375rem", border: "none",
                background: "transparent", cursor: "pointer",
                color: "hsl(var(--muted-foreground))",
                alignItems: "center",
              }}
            >
              {expanded
                ? <Minimize2 style={{ width: "1rem", height: "1rem" }} />
                : <Maximize2 style={{ width: "1rem", height: "1rem" }} />}
            </button>
            <button
              onClick={handleClose}
              aria-label="Close"
              style={{
                padding: "0.375rem", borderRadius: "0.375rem", border: "none",
                background: "transparent", cursor: "pointer",
                color: "hsl(var(--muted-foreground))",
                display: "flex", alignItems: "center",
              }}
            >
              <X style={{ width: "1rem", height: "1rem" }} />
            </button>
          </div>
        </div>

        {/* Fields */}
        <div style={{ display: "flex", flexDirection: "column", borderBottom: "1px solid hsl(var(--border))", flexShrink: 0 }}>
          <div style={{ ...fieldStyle, background: "hsl(var(--muted) / 0.3)" }}>
            <span style={labelStyle}>From:</span>
            <select
              value={fromEmail}
              onChange={e => setFromEmail(e.target.value)}
              disabled={isLlcInbox}
              title={isLlcInbox ? "Locked to this LLC's sender" : undefined}
              style={{
                ...inputStyle,
                background: "transparent",
                cursor: isLlcInbox ? "not-allowed" : "pointer",
                appearance: "none",
              }}
            >
              {fromOptions.map(opt => (
                <option
                  key={opt.email}
                  value={opt.email}
                  style={{ color: "hsl(var(--foreground))", background: "hsl(var(--background))" }}
                >
                  {opt.name} {opt.email ? `<${opt.email}>` : ""}
                </option>
              ))}
            </select>
          </div>

          {isLlcInbox && !llcIdentity?.ready && (
            <div style={{
              padding: "0.4rem 0.75rem", fontSize: "0.7rem",
              color: "hsl(var(--destructive))",
              background: "hsl(var(--destructive) / 0.08)",
              borderBottom: "1px solid hsl(var(--border) / 0.5)",
            }}>
              Sending disabled — {llcIdentity?.reason} Configure this LLC's sender before composing.
            </div>
          )}

          <div style={fieldStyle}>
            <span style={labelStyle}>To:</span>
            <RecipientAutocomplete
              autoFocus
              multiple
              value={toEmail}
              onChange={(v, matched) => { setToEmail(v); setMatchedRecipient(matched); }}
              onPick={saveAsContact.rememberName}
              inputStyle={inputStyle}
            />
            <button onClick={() => setShowCc(s => !s)} style={toggleBtnStyle(showCc)}>CC</button>
            <button onClick={() => setShowBcc(s => !s)} style={toggleBtnStyle(showBcc)}>BCC</button>
          </div>

          {showCc && (
            <div style={fieldStyle}>
              <span style={labelStyle}>CC:</span>
              <RecipientAutocomplete
                multiple
                value={cc}
                onChange={v => setCc(v)}
                onPick={saveAsContact.rememberName}
                placeholder="cc@example.com"
                inputStyle={inputStyle}
              />
            </div>
          )}

          {showBcc && (
            <div style={fieldStyle}>
              <span style={labelStyle}>BCC:</span>
              <RecipientAutocomplete
                multiple
                value={bcc}
                onChange={v => setBcc(v)}
                onPick={saveAsContact.rememberName}
                placeholder="bcc@example.com"
                inputStyle={inputStyle}
              />
            </div>
          )}

          <SaveAsContactOptions
            fields={[toEmail, cc, bcc]}
            ticked={saveAsContact.ticked}
            onToggle={saveAsContact.toggle}
          />

          <ProtectedEmailToggle state={protection} onChange={setProtectedTicked} disabled={isReadOnly || sendMutation.isPending} />

          <div style={fieldStyle}>
            <span style={labelStyle}>Subject:</span>
            <input value={subject} onChange={e => setSubject(e.target.value)}
              placeholder="Email subject" style={inputStyle} />
          </div>
        </div>

        {/* Zone 1 — Rich text formatting toolbar. Theme-aware via the
            shared component. Paperclip / Image / Sparkles moved to the
            footer (Zone 4) so this row stays focused on text formatting,
            matching the inline reply composer redesign. */}
        <RichTextToolbar onExec={execCmd} />

        {/* Editable body.
            The `composer-editor-light` class turns the writing area into a
            fixed white / dark-text "light island" via a scoped <style>
            block below — the same approach GHLThreadPanel uses for
            rendering incoming email bodies. Done in CSS, NOT via inline
            color on the editor, so saved/sent innerHTML stays byte-
            identical. */}
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          className="composer-editor-light"
          onInput={() => setBodyHtml(editorRef.current?.innerHTML || "")}
          data-placeholder="Write your message..."
          style={{
            flex: 1, minHeight: "200px", maxHeight: "300px",
            overflowY: "auto",
            padding: "0.875rem 1rem",
            fontSize: "0.875rem", lineHeight: "1.6",
            // No inline color here on purpose: Chrome copies the editor's own
            // inline color into a <span> when two lines are joined with
            // Backspace/Delete. The color comes from .composer-editor-light.
            outline: "none",
          }}
        />
        <style>{`
          .compose-expand-btn { display: none; }
          @media (max-width: 767px) {
            /* Phones: the compose window fills the screen, the editor takes the
               spare height, and Send stays at the bottom above the home bar. */
            .compose-modal-card {
              width: 100vw !important; max-width: 100vw !important;
              height: 100dvh; max-height: 100dvh !important;
              border-radius: 0 !important; border: 0 !important;
              padding-top: env(safe-area-inset-top);
              padding-bottom: env(safe-area-inset-bottom);
            }
            .compose-modal-card .composer-editor-light { max-height: none !important; font-size: 1rem !important; }
            .compose-modal-card input, .compose-modal-card textarea { font-size: 16px !important; }
          }
          @media (min-width: 768px) {
            .compose-expand-btn { display: flex; }
            .compose-modal-card.is-expanded { width: 1100px !important; height: 85vh; max-height: 85vh !important; }
            .compose-modal-card.is-expanded .composer-editor-light { max-height: none !important; }
          }
          [data-placeholder]:empty:before {
            content: attr(data-placeholder);
            color: hsl(var(--muted-foreground));
            pointer-events: none;
          }
          /* Light "email canvas" for the composer writing area.
             Mirrors GHLThreadPanel's reading-pane approach so the quoted
             text (#555/#666) and the sender's black-on-white blocks that
             appear in replies/forwards stay readable in both the dark and
             light comms themes. Fixed hex values, NOT theme variables —
             !important is needed to defeat the pre-existing inline
             color: hsl(var(--foreground)) on the editor container. This
             is container styling only; nothing here lands in innerHTML. */
          .composer-editor-light { background: #ffffff !important; color: #1a1a1a !important; }
          .composer-editor-light[data-placeholder]:empty:before { color: #6b7280 !important; }
          .composer-editor-light p { margin: 0.5rem 0; }
          .composer-editor-light a { text-decoration: underline; color: #0b57d0; }
          .composer-editor-light img { max-width: 100%; height: auto; border-radius: 0.25rem; }
          .composer-editor-light blockquote { border-left: 4px solid #dadce0; padding-left: 0.75rem; color: #5f6368; }
          .composer-editor-light table { max-width: 100%; }
          .composer-editor-light th,
          .composer-editor-light td,
          .composer-editor-light h1,
          .composer-editor-light h2,
          .composer-editor-light h3,
          .composer-editor-light li { color: #1a1a1a; }
        `}</style>

        {/* Zone 3 — Attachment previews (conditional). Image attachments
            render as 120px thumbnails via blob URL, non-image as pill chips. */}
        <AttachmentPreviewList attachments={attachments} onRemove={removeAttachment} />

        {/* Zone 4 — Footer / action toolbar.
            Left cluster: Paperclip / Image / Sparkles (matches the inline
            composer's bottom bar so the two surfaces feel like the same
            UX). Right cluster: Cancel + Send. */}
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          gap: "0.5rem", padding: "0.625rem 1rem",
          borderTop: "1px solid hsl(var(--border))",
          background: "hsl(var(--muted)/0.15)",
          flexShrink: 0,
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.125rem" }}>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach file"
              title="Attach file"
              style={composerIconBtnStyle()}
              onMouseEnter={(e) => { e.currentTarget.style.background = "hsl(var(--muted)/0.6)"; e.currentTarget.style.color = "hsl(var(--foreground))"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "hsl(var(--muted-foreground))"; }}
            >
              <Paperclip style={{ width: "1.125rem", height: "1.125rem" }} />
            </button>
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              aria-label="Insert image"
              title="Insert image"
              style={composerIconBtnStyle()}
              onMouseEnter={(e) => { e.currentTarget.style.background = "hsl(var(--muted)/0.6)"; e.currentTarget.style.color = "hsl(var(--foreground))"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "hsl(var(--muted-foreground))"; }}
            >
              <ImageIcon style={{ width: "1.125rem", height: "1.125rem" }} />
            </button>
            <button
              type="button"
              onClick={() => {
                console.log("[ComposeEmailModal] AI assist clicked");
                toast({ title: "AI assist coming soon", description: "Suggest replies, summarize threads, polish tone — in development." });
              }}
              aria-label="AI assist (Beta)"
              title="AI assist — coming soon"
              style={composerIconBtnStyle()}
              onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(212,175,55,0.10)"; e.currentTarget.style.color = "#d4af37"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "hsl(var(--muted-foreground))"; }}
            >
              <Sparkles style={{ width: "1.125rem", height: "1.125rem" }} />
            </button>
            <input ref={fileInputRef} type="file" multiple style={{ display: "none" }} onChange={handleFileSelect} />
            <input ref={imageInputRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={handleFileSelect} />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <button
              onClick={handleClose}
              style={{
                padding: "0.5rem 1rem", borderRadius: "0.5rem",
                border: "1px solid hsl(var(--border))", background: "transparent",
                fontSize: "0.875rem", cursor: "pointer", color: "hsl(var(--foreground))",
              }}
            >
              Cancel
            </button>
            <button
              onClick={() => { if (!isReadOnly) sendMutation.mutate(); }}
              disabled={isReadOnly || sendMutation.isPending || !toEmail.trim() || !subject.trim() || !bodyHtml || (isLlcInbox && !llcIdentity?.ready)}
              title={isReadOnly ? READ_ONLY_MESSAGE : (isLlcInbox && !llcIdentity?.ready ? llcIdentity?.reason : undefined)}
              style={{
                display: "flex", alignItems: "center", gap: "0.5rem",
                padding: "11px 22px", borderRadius: "0.5rem",
                minHeight: "44px", minWidth: "96px",
                background: "hsl(var(--primary))",
                color: "hsl(var(--primary-foreground))",
                border: "none", fontSize: "0.875rem", fontWeight: "600",
                cursor: isReadOnly ? "not-allowed" : "pointer",
                opacity: (isReadOnly || sendMutation.isPending || !toEmail.trim() || !subject.trim() || !bodyHtml || (isLlcInbox && !llcIdentity?.ready)) ? 0.5 : 1,
                transition: "box-shadow 150ms ease, transform 100ms ease",
              }}
            >
              {sendMutation.isPending
                ? <Loader2 style={{ width: "1rem", height: "1rem", animation: "spin 0.8s linear infinite" }} />
                : <Send style={{ width: "1rem", height: "1rem" }} />}
              Send
            </button>
          </div>
        </div>
      </div>
  );
}
