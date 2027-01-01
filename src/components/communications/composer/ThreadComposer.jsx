import React, { useState, useRef, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth, useReadOnlyMode } from "@/lib/AuthContext";
import { READ_ONLY_MESSAGE } from "@/components/ReadOnlyTooltip";
import { getDepartmentEmailConfig } from "@/lib/departmentEmailConfig";
import { useLlcSenders, findLlcSender, resolveLlcSenderIdentity, buildLlcSignatureHtml, isWorkforceThread } from "@/lib/llcSenders";
import { mailboxSignatureHtml, signatureBlockHtml, findSignatureElement, swapSignature } from "@/lib/mailboxSignatures";
import { fromNameForAddress } from "@/lib/composerFrom";
import { buildReplyAllRecipients, buildReplyRecipients, buildReplySubject, pickReplySource } from "@/lib/replyAllRecipients";
import { buildQuotedHtml, escapeForHtml } from "@/lib/replyQuote";
import { useDraftAutoSave } from "@/lib/useDraftAutoSave";
import { assertCrmSendOk } from "@/lib/crmSendResult";
import { uploadCommunicationAttachment } from "@/lib/supabaseStorageClient";
import {
  Send, Loader2, Mail, MessageSquare, Paperclip,
  Image as ImageIcon, Sparkles,
} from "lucide-react";
import VoiceToTextButton from "../VoiceToTextButton";
import RichTextToolbar from "./RichTextToolbar";
import AttachmentPreviewList from "./AttachmentPreviewList";
import { useToast } from "@/components/ui/use-toast";
import RecipientAutocomplete from "../RecipientAutocomplete";
import SaveAsContactOptions from "../SaveAsContactOptions";
import { useSaveAsContact } from "@/hooks/useSaveAsContact";
import ProtectedEmailToggle from "../ProtectedEmailToggle";
import { useSecureEmailMode } from "@/hooks/useSecureEmailMode";
import { protectedState, isProtectedConversation, withSecureTwins } from "@/lib/secureEmail";
import { cleanAddressList, describeSaveResult } from "@/lib/emailRecipients";
import { sanitizeOutgoingEmailHtml } from "@/lib/emailHtmlColors";
import { signLinksForServerFetch } from "@/lib/storageUrls";

// ── Shared composer chrome helpers ─────────────────────────────────────────
// These were lifted verbatim from GHLThreadPanel so the pop-out composer
// renders the same buttons / channel toggle / from-selector that users
// already know. No behavior changes — only the file they live in.

function FromSelect({ value, onChange, options }) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      style={{
        background: "transparent", border: "none", outline: "none",
        fontSize: "0.6875rem", fontWeight: "600",
        color: "hsl(var(--foreground))", cursor: "pointer",
        padding: "0", appearance: "auto",
      }}
    >
      {options.map(opt => (
        <option key={opt.email} value={opt.email}>
          {opt.name} &lt;{opt.email}&gt;
        </option>
      ))}
    </select>
  );
}

const actionIconStyle = { width: "1.125rem", height: "1.125rem" };

function ActionIconButton({ onClick, ariaLabel, title, children, disabled = false, goldHover = false }) {
  const baseColor = "hsl(var(--muted-foreground))";
  const hoverColor = goldHover ? "#d4af37" : "hsl(var(--foreground))";
  const hoverBg = goldHover ? "rgba(212,175,55,0.10)" : "hsl(var(--muted)/0.6)";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      title={title}
      style={{
        width: "36px", height: "36px",
        display: "flex", alignItems: "center", justifyContent: "center",
        padding: 0, background: "transparent",
        border: "none", borderRadius: "0.5rem",
        color: baseColor,
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.5 : 1,
        transition: "background 120ms ease, color 120ms ease",
      }}
      onMouseEnter={(e) => {
        if (disabled) return;
        e.currentTarget.style.background = hoverBg;
        e.currentTarget.style.color = hoverColor;
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = "transparent";
        e.currentTarget.style.color = baseColor;
      }}
    >
      {children}
    </button>
  );
}

function ChannelToggle({ channel, onChange }) {
  const seg = (active) => ({
    display: "flex", alignItems: "center", gap: "0.25rem",
    height: "28px", padding: "0 0.625rem",
    border: "none",
    background: active ? "hsl(var(--foreground))" : "transparent",
    color: active ? "hsl(var(--background))" : "hsl(var(--muted-foreground))",
    fontSize: "0.6875rem", fontWeight: "600",
    cursor: active ? "default" : "pointer",
    transition: "background 150ms ease, color 150ms ease",
  });
  return (
    <div
      role="radiogroup"
      aria-label="Send as"
      style={{
        display: "inline-flex", alignItems: "center",
        height: "32px", padding: "2px",
        borderRadius: "9999px",
        background: "hsl(var(--muted)/0.5)",
        border: "1px solid hsl(var(--border))",
      }}
    >
      <button
        type="button"
        role="radio"
        aria-checked={channel === "email"}
        onClick={() => onChange("email")}
        style={{ ...seg(channel === "email"), borderRadius: "9999px" }}
      >
        <Mail style={{ width: "0.8125rem", height: "0.8125rem" }} />
        Email
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={channel === "sms"}
        onClick={() => onChange("sms")}
        style={{ ...seg(channel === "sms"), borderRadius: "9999px" }}
      >
        <MessageSquare style={{ width: "0.8125rem", height: "0.8125rem" }} />
        SMS
      </button>
    </div>
  );
}

/**
 * ThreadComposer
 *
 * Lifted-and-shifted version of the rich composer that used to live docked
 * at the bottom of GHLThreadPanel. ALL composer state, refs, queries, send
 * mutation, and JSX were copied here verbatim — the only additions are:
 *   - `actionMode` prop: 'reply' | 'replyAll' | 'forward' | 'new'
 *   - prefill of To / CC / Subject / quoted-body based on actionMode
 *   - onSent / onClose callbacks so the pop-out shell can close on send
 *   - getHasContent imperative-handle so the close button can prompt to discard
 *
 * Send pipeline (crmSendMessage, attachment_urls, Supabase upload) is byte-
 * identical to the original.
 */
const ThreadComposer = React.forwardRef(function ThreadComposer({
  thread,
  actionMode = "reply",
  onSent,
  onClose,
  // When the popout opens for a thread that already has a draft on file,
  // the parent looks it up and passes it here. The composer then prefills
  // from the draft instead of the blank/quoted default. `null` = no draft.
  initialDraft = null,
  // The current user's saved email signature (HTML). Used only when the From
  // address is a personal mailbox without a mailbox signature (see
  // src/lib/mailboxSignatures.js). Seeded into fresh reply/replyAll/forward/new
  // bodies — never into a restored draft.
  signatureHtml = "",
}, ref) {
  const { user, actualUser, functionalRole } = useAuth();
  const isReadOnly = useReadOnlyMode();
  const qc = useQueryClient();
  const editorRef = useRef(null);
  const fileInputRef = useRef(null);
  const imageInputRef = useRef(null);
  const { toast } = useToast();

  const [channel, setChannel] = useState("email");
  const [body, setBody] = useState("");
  const [bodyHtml, setBodyHtml] = useState("");
  const [subject, setSubject] = useState("");
  const [protectedTicked, setProtectedTicked] = useState(false);
  const [toEmail, setToEmail] = useState("");
  const [fromEmail, setFromEmail] = useState("");
  const [fromName, setFromName] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [showBcc, setShowBcc] = useState(false);
  const [attachments, setAttachments] = useState([]);
  const [composerFocused, setComposerFocused] = useState(false);
  // "Save as contact" boxes; ticked addresses are saved after a successful send.
  const saveAsContact = useSaveAsContact();
  const resetSaveAsContact = saveAsContact.reset;
  useEffect(() => { resetSaveAsContact(); }, [thread?.id, actionMode, resetSaveAsContact]);

  const { data: linkedContact } = useQuery({
    queryKey: ["comm-contact", thread?.contact_id],
    queryFn: () => base44.entities.CommunicationContact.filter({ id: thread.contact_id }),
    enabled: !!thread?.contact_id,
    select: res => res[0] || null,
  });

  const { data: messages = [] } = useQuery({
    queryKey: ["thread-messages", thread?.id],
    queryFn: () => base44.entities.CommunicationMessage.filter({ thread_id: thread.id }, "created_date", 500),
    enabled: !!thread?.id,
  });

  // LLC "timesheet" inbox identity. When this thread belongs to an LLC inbox
  // (department_key === 'workforce'), the outbound From / Reply-To MUST be that
  // LLC's sender — never the user's personal address or a department default.
  // If the sender row is incomplete, sending is disabled with a reason.
  const isLlcThread = isWorkforceThread(thread);
  const { data: llcSenders = [], isFetched: llcSendersFetched } = useLlcSenders(isLlcThread);
  const llcSender = isLlcThread ? findLlcSender(llcSenders, thread?.department_inbox_id) : null;
  const llcIdentity = isLlcThread ? resolveLlcSenderIdentity(llcSender) : null;

  const deptConfig = thread?.department_key ? getDepartmentEmailConfig(thread.department_key) : null;
  const userPersonalFrom = user?.inbox_email || null;
  const userDisplayName = `${user?.first_name || ""} ${user?.last_name || ""}`.trim() || user?.email || "Sacramento Senior Care";
  const fromOptions = useMemo(() => {
    const opts = [];
    if (userPersonalFrom) opts.push({ email: userPersonalFrom, name: userDisplayName });
    if (deptConfig?.public_email && deptConfig.public_email !== userPersonalFrom) {
      opts.push({
        email: deptConfig.public_email,
        name: deptConfig.display_name || deptConfig.department_name || "Sacramento Senior Care",
      });
    }
    if (opts.length === 0) opts.push({ email: "noreply@sacseniorcarecrm.com", name: "Sacramento Senior Care" });
    return opts;
  }, [userPersonalFrom, userDisplayName, deptConfig?.public_email, deptConfig?.display_name, deptConfig?.department_name]);

  // Default From for this thread (non-LLC). Shared by the From init effect and
  // the signature seed so the seeded signature matches the default From.
  const isTeamThread = !!thread && (thread.inbox_type === "team" || (!thread.inbox_type && !thread.assigned_to));
  const defaultFromEmail = isTeamThread && deptConfig
    ? deptConfig.public_email
    : (user?.inbox_email || deptConfig?.public_email || "noreply@sacseniorcarecrm.com");

  // Another conversation starts unticked. Before the draft effect below, which may tick it again.
  useEffect(() => { setProtectedTicked(false); }, [thread?.id]);

  // Initialize From / channel / subject from thread context. Same flow as the
  // old docked composer's first useEffect — calendar of state is identical.
  useEffect(() => {
    if (!thread) return;
    const threadChannel = thread.source_channel === "sms" ? "sms" : "email";
    setChannel(threadChannel);

    // LLC inbox From is driven by the dedicated effect below (llcIdentity).
    if (isLlcThread) return;

    setFromEmail(defaultFromEmail);
    if (isTeamThread && deptConfig) {
      setFromName(deptConfig.display_name || deptConfig.department_name || "Sacramento Senior Care");
    } else {
      setFromName(`${user?.first_name || ""} ${user?.last_name || ""}`.trim() || "Sacramento Senior Care");
    }
  }, [thread?.id, user?.id, deptConfig?.public_email, isLlcThread]);

  // LLC inbox: lock From / display-name to the LLC sender identity. Runs once
  // the sender row resolves (it may arrive after the first render). Empty when
  // the identity isn't ready — the send path is disabled in that case.
  useEffect(() => {
    if (!isLlcThread) return;
    setFromEmail(llcIdentity?.fromEmail || "");
    setFromName(llcIdentity?.fromName || "");
  }, [isLlcThread, llcIdentity?.fromEmail, llcIdentity?.fromName]);

  // Prefill subject, recipients, and quoted body when messages arrive (or the
  // action mode changes). We only run this once per (thread, actionMode)
  // transition so the user's edits aren't clobbered on re-render.
  // If an `initialDraft` was loaded for this thread, the draft's contents
  // win over the standard quoted-original prefill so reopening restores
  // in-progress work. The draft applies once on the first prefill pass and
  // then the user's keystrokes drive subsequent updates.
  const prefilledKeyRef = useRef(null);
  const draftAppliedRef = useRef(false);
  // Signature tracking for From switches: the address the seeded signature was
  // built for (null = no seeded signature to swap — drafts, empty threads,
  // LLC threads), and the signature element's innerHTML as we last set it (a
  // mismatch means the user edited it by hand — never overwrite that).
  const sigFromRef = useRef(null);
  const lastAutoSigRef = useRef(null);
  useEffect(() => {
    if (!thread) return;
    const key = `${thread.id}::${actionMode}::${messages.length}::${initialDraft?.id || "none"}`;
    if (prefilledKeyRef.current === key) return;
    if (initialDraft && !draftAppliedRef.current) {
      draftAppliedRef.current = true;
      setToEmail(initialDraft.to_email || "");
      setCc(initialDraft.cc || "");
      setShowCc(!!initialDraft.cc);
      setBcc(initialDraft.bcc || "");
      setShowBcc(!!initialDraft.bcc);
      setSubject(initialDraft.subject || "");
      setProtectedTicked(!!initialDraft.is_protected);
      const html = initialDraft.body_html || "";
      setBodyHtml(html);
      if (editorRef.current) editorRef.current.innerHTML = html;
      setBody(initialDraft.body_text || "");
      sigFromRef.current = null;
      prefilledKeyRef.current = key;
      return;
    }
    if (messages.length === 0 && thread) {
      // No messages yet — still set subject from thread title for the new-email path.
      const subj = thread.subject || "";
      if (actionMode === "forward") {
        setSubject(subj.startsWith("Fwd:") ? subj : `Fwd: ${subj}`);
      } else if (actionMode === "new") {
        setSubject("");
      } else {
        setSubject(subj.startsWith("Re:") ? subj : `Re: ${subj}`);
      }
      if (linkedContact?.email && actionMode !== "forward" && actionMode !== "new") {
        setToEmail(linkedContact.email);
      }
      prefilledKeyRef.current = key;
      return;
    }

    // LLC threads sign off as the LLC (TKT-01051) — wait for the sender row so
    // the signature isn't seeded before the LLC name is known.
    if (isLlcThread && !llcSendersFetched) return;

    const lastInbound = [...messages].reverse().find(m => m.direction === "inbound");
    const baseSubject = (lastInbound?.subject || thread.subject || "").replace(/^(re:|fwd?:)\s*/i, "").trim();

    // Signature block (blank line to type above + signature). Empty signature
    // ⇒ "" so behavior is unchanged. Seeded into fresh bodies only — the draft
    // branch above returned early, so restored drafts never get it re-added.
    // LLC inbox threads use "Thank you, <LLC name>" (TKT-01051); everything
    // else signs as the From mailbox (mailboxSignatures.js).
    const sigFrom = fromEmail || defaultFromEmail;
    const sig = (isLlcThread
      ? buildLlcSignatureHtml(llcIdentity)
      : mailboxSignatureHtml(sigFrom, signatureHtml)).trim();
    const sigBlock = signatureBlockHtml(sig);

    if (actionMode === "reply") {
      // Reply answers the LATEST email in the thread, whichever side sent it
      // (same source as Reply All). The old code used the last INBOUND
      // message only, so a thread we started came up with an empty To and an
      // empty quote. Rules live in src/lib/replyAllRecipients.js.
      const source = pickReplySource(messages);
      const ownAddresses = withSecureTwins([
        user?.email, user?.inbox_email, fromEmail, defaultFromEmail,
        deptConfig?.public_email, deptConfig?.reply_to_email, deptConfig?.inbox_email,
        ...(deptConfig?.legacy_inbox_emails || []),
        llcIdentity?.fromEmail,
      ]);
      const to = buildReplyRecipients(source, ownAddresses);
      setToEmail(to.length ? to.join(", ") : (linkedContact?.email || ""));
      setSubject(buildReplySubject(source, thread.subject));
      setCc("");
      setBcc("");
      setShowCc(false);
      setShowBcc(false);
      const quoted = sigBlock + buildQuotedHtml(source);
      setBodyHtml(quoted);
      if (editorRef.current) editorRef.current.innerHTML = quoted;
    } else if (actionMode === "replyAll") {
      // Reply All answers the LATEST message in the thread, whichever side
      // sent it. The old code only looked at the last INBOUND message, so a
      // thread we started (every message outbound) came up with To and CC
      // empty. Rules live in src/lib/replyAllRecipients.js.
      const source = [...messages].reverse().find(m => m.channel === "email") || messages[messages.length - 1];
      const ownAddresses = withSecureTwins([
        user?.email, user?.inbox_email, fromEmail, defaultFromEmail,
        deptConfig?.public_email, deptConfig?.reply_to_email, deptConfig?.inbox_email,
        ...(deptConfig?.legacy_inbox_emails || []),
        llcIdentity?.fromEmail,
      ]);
      const { to, cc: ccList } = buildReplyAllRecipients(source, ownAddresses);
      setToEmail(to.length ? to.join(", ") : (linkedContact?.email || ""));
      setCc(ccList.join(", "));
      setShowCc(ccList.length > 0);
      setBcc("");
      setShowBcc(false);
      setSubject(baseSubject ? `Re: ${baseSubject}` : "Re: (no subject)");
      const quoted = sigBlock + buildQuotedHtml(source);
      setBodyHtml(quoted);
      if (editorRef.current) editorRef.current.innerHTML = quoted;
    } else if (actionMode === "forward") {
      setToEmail("");
      setCc("");
      setBcc("");
      setShowCc(false);
      setShowBcc(false);
      setSubject(baseSubject ? `Fwd: ${baseSubject}` : "Fwd: (no subject)");
      // Forward the LAST message regardless of direction (sent or received) —
      // that's what the user is most likely reading.
      const source = messages[messages.length - 1];
      const quoted = buildQuotedHtml(source, { forwarding: true });
      // Note: original attachments aren't auto-forwarded in this phase — the
      // user would have to re-upload. We mention this in the quoted block when
      // attachment_count > 0 so they know.
      const attNote = source?.attachment_count > 0
        ? `<p style="color:#888; font-size: 0.85em;"><em>(Original message included ${source.attachment_count} attachment${source.attachment_count === 1 ? "" : "s"} — re-attach below if needed.)</em></p>`
        : "";
      const html = sigBlock + quoted + attNote;
      setBodyHtml(html);
      if (editorRef.current) editorRef.current.innerHTML = html;
    } else if (actionMode === "new") {
      setToEmail("");
      setCc(""); setBcc("");
      setShowCc(false); setShowBcc(false);
      setSubject("");
      setBodyHtml(sigBlock);
      if (editorRef.current) editorRef.current.innerHTML = sigBlock;
    }
    sigFromRef.current = isLlcThread ? null : sigFrom;
    lastAutoSigRef.current = findSignatureElement(editorRef.current)?.innerHTML ?? null;
    prefilledKeyRef.current = key;
  }, [thread?.id, actionMode, messages.length, linkedContact?.email, user?.email, user?.inbox_email, llcSendersFetched]);

  // From switched: swap the signature to the new mailbox's, leaving the typed
  // text and the quoted message alone. A signature added where there was none
  // goes above the quoted message.
  useEffect(() => {
    if (isLlcThread || sigFromRef.current == null || !fromEmail || fromEmail === sigFromRef.current) return;
    sigFromRef.current = fromEmail;
    const editor = editorRef.current;
    if (!editor) return;
    const quote = editor.querySelector(':scope > div[style*="border-left"]');
    const spacer = quote?.previousElementSibling;
    const insertBefore = spacer && spacer.tagName === "DIV" && spacer.textContent === "" ? spacer : quote;
    const { status, html } = swapSignature(
      editor, mailboxSignatureHtml(fromEmail, signatureHtml), lastAutoSigRef.current, { insertBefore },
    );
    lastAutoSigRef.current = html;
    if (status === "replaced" || status === "inserted") setBodyHtml(editor.innerHTML || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromEmail]);

  async function handleFileSelect(e) {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    e.target.value = "";
    const startIdx = attachments.length;
    const placeholders = files.map(f => ({
      name: f.name,
      url: null,
      uploading: true,
      previewUrl: f.type?.startsWith("image/") ? URL.createObjectURL(f) : null,
    }));
    setAttachments(prev => [...prev, ...placeholders]);
    await Promise.all(files.map(async (file, i) => {
      try {
        const { file_url } = await uploadCommunicationAttachment(file);
        setAttachments(prev => {
          const next = [...prev];
          const prevItem = next[startIdx + i] || {};
          next[startIdx + i] = { ...prevItem, name: file.name, url: file_url, uploading: false };
          return next;
        });
      } catch (err) {
        toast({
          title: `Failed to upload ${file.name}`,
          description: err.message,
          variant: "destructive",
        });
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

  function handleAiAssistClick() {
    toast({
      title: "AI assist coming soon",
      description: "Suggest replies, summarize threads, polish tone — in development.",
    });
  }

  const handleVoiceTranscript = (text) => {
    if (!text) return;
    if (channel === "email") {
      const current = editorRef.current?.innerHTML || "";
      const needsSpace = current && !/(?:\s|&nbsp;|<br\s*\/?>|<\/p>|<\/div>)$/i.test(current);
      const newHtml = current + (needsSpace ? " " : "") + escapeForHtml(text);
      if (editorRef.current) editorRef.current.innerHTML = newHtml;
      setBodyHtml(newHtml);
    } else {
      setBody((prev) => {
        const needsSpace = prev && !/\s$/.test(prev);
        return prev + (needsSpace ? " " : "") + text;
      });
    }
  };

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

  // Imperative handle so the pop-out shell can ask "is there content to lose?"
  // before letting the user close the window. Comparing against the quoted-
  // original baseline means just hitting Reply and then closing won't trigger
  // a discard prompt unless the user actually typed something. Defined HERE
  // (before useDraftAutoSave) so `isDirty` can drive the auto-save gate.
  const baselineHtmlRef = useRef("");
  useEffect(() => {
    baselineHtmlRef.current = bodyHtml;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread?.id, actionMode, initialDraft?.id]);

  function htmlToPlain(html) {
    const d = document.createElement("div");
    d.innerHTML = html || "";
    return (d.textContent || d.innerText || "").trim();
  }

  // "Dirty" means: the user has typed something past the prefill baseline,
  // OR they've attached anything, OR the SMS textarea has content. A draft
  // is only persisted once the composer is dirty — opening Reply and
  // closing without typing won't leave a stub draft behind.
  const plainNow = htmlToPlain(bodyHtml);
  const plainBase = htmlToPlain(baselineHtmlRef.current);
  const isDirty = (plainNow !== plainBase)
    || (channel === "sms" && body.trim().length > 0)
    || attachments.length > 0
    || (initialDraft && !!initialDraft.id);

  // Auto-save the in-progress reply as a CommunicationDraft. Drafts are
  // scoped to (actualUser, thread) — actualUser per the View As rule —
  // and stored in their OWN entity so they can't leak into the message
  // read paths. Disabled while sending (we delete on success) and while
  // read-only (no writes when impersonating).
  // Protected email. Undefined while the switch is off, so the draft never names a column that may not exist yet.
  const secureMode = useSecureEmailMode(channel === "email");
  const protection = protectedState({
    mode: secureMode,
    functionalRole,
    ticked: protectedTicked,
    recipients: [toEmail, cc, bcc].filter(Boolean).join(","),
    conversationProtected: isProtectedConversation(messages),
    fromEmail: isLlcThread ? llcIdentity?.fromEmail : fromEmail,
  });

  const { draftId, flushSave, clearDraft } = useDraftAutoSave({
    enabled: !!thread && !isReadOnly,
    userId: actualUser?.id,
    threadId: thread?.id,
    channel,
    initialDraftId: initialDraft?.id || null,
    isDirty,
    fields: {
      toEmail, cc, bcc, subject,
      bodyHtml,
      bodyText: channel === "sms" ? body : "",
      isProtected: secureMode === "off" ? undefined : protectedTicked,
    },
  });

  const sendMutation = useMutation({
    mutationFn: async () => {
      const plainBody = channel === "email"
        ? (() => { const d = document.createElement("div"); d.innerHTML = bodyHtml; return d.textContent || d.innerText || ""; })()
        : body;
      if (!plainBody.trim()) throw new Error("Message body is required");

      // Hard stop: never send from an LLC inbox with a wrong/blank identity.
      if (isLlcThread && !llcIdentity?.ready) {
        throw new Error(llcIdentity?.reason || "This LLC inbox cannot send email yet.");
      }

      if (channel === "sms") {
        const phone = linkedContact?.phone;
        if (!phone) throw new Error("No phone number for this contact");
        // crm-send-messages always returns HTTP 200 even on failure (the error
        // is in the body), so inspect the result and throw on any failure —
        // which routes to onError, keeping the draft and surfacing the reason.
        const smsResult = await base44.functions.invoke("crmSendMessage", {
          type: "sms",
          to_phone: phone,
          contact_name: toEmail || phone,
          conversation_id: thread.id,
          thread_id: thread.id,
          text: body.trim(),
        });
        assertCrmSendOk(smsResult);
      } else {
        const toList = cleanAddressList(toEmail);
        const ccList = cleanAddressList(cc);
        const bccList = cleanAddressList(bcc);
        if (!toList) throw new Error("No recipient email");
        const targetThreadId = thread.id;
        const emailPlainText = (() => { const d = document.createElement("div"); d.innerHTML = bodyHtml; return d.textContent || d.innerText || ""; })();
        const attachmentUrls = attachments.filter(a => a.url).map(a => a.url);
        // crm-send-messages always returns HTTP 200 even on failure (the error
        // is in the body), so the resolved invoke is NOT proof the email left.
        // Throw on any failure → onError keeps the draft and shows the reason.
        const emailResult = await base44.functions.invoke("crmSendMessage", {
          type: "email",
          to_email: toList,
          from_email: isLlcThread ? llcIdentity.fromEmail : fromEmail,
          from_display_name: isLlcThread ? llcIdentity.fromName : (fromName || deptConfig?.display_name || null),
          reply_to_email: isLlcThread ? llcIdentity.replyTo : (deptConfig?.reply_to_email || null),
          contact_name: (linkedContact ? `${linkedContact.first_name || ""} ${linkedContact.last_name || ""}`.trim() : null) || toEmail,
          conversation_id: targetThreadId,
          thread_id: targetThreadId,
          text: emailPlainText.trim(),
          body_html: sanitizeOutgoingEmailHtml(bodyHtml),
          subject: subject.trim() || `Re: ${thread.subject || "(No subject)"}`,
          cc: ccList || undefined,
          bcc: bccList || undefined,
          protected: protection.on || protectedTicked || undefined,
          attachment_urls: attachmentUrls.length ? await signLinksForServerFetch(attachmentUrls) : undefined,
        });
        assertCrmSendOk(emailResult);
      }
      await base44.entities.CommunicationThread.update(thread.id, { last_message_at: new Date().toISOString() });
      // Sent. Now save any ticked "Save as contact" addresses (never throws).
      if (channel === "email") {
        return saveAsContact.saveTicked([toEmail, cc, bcc]);
      }
      return null;
    },
    onSuccess: async (saveResult) => {
      const saved = describeSaveResult(saveResult);
      if (saved) {
        toast({
          title: saved.failed ? "Reply sent, contact not saved" : "Contact saved",
          description: saved.description,
          variant: saved.failed ? "destructive" : undefined,
        });
      }
      saveAsContact.reset();
      setBody(""); setBodyHtml("");
      setAttachments([]);
      if (editorRef.current) editorRef.current.innerHTML = "";
      // Delete the persisted draft for this thread — the message is sent
      // and no longer in progress. Awaited so the Drafts list reflects
      // the deletion before the popout's onSent handler closes the window.
      try { await clearDraft(); } catch { /* drafts list will reconcile */ }
      qc.invalidateQueries({ queryKey: ["thread-messages", thread?.id] });
      qc.invalidateQueries({ queryKey: ["comm-threads-main"] });
      qc.invalidateQueries({ queryKey: ["communication-drafts", actualUser?.id] });
      if (onSent) onSent();
    },
    // A failed send throws before onSuccess, so the draft is NOT deleted and
    // the window is NOT closed; surface the reason instead of failing silently.
    onError: (err) => toast({ title: "Failed to send", description: err.message, variant: "destructive" }),
  });

  React.useImperativeHandle(ref, () => ({
    hasUnsentContent: () => isDirty,
    // Force-flush any pending debounced save before the popout closes,
    // so the user's most recent keystrokes always land in the draft even
    // if they close inside the 1.5s debounce window.
    flushDraft: () => flushSave(),
    getDraftId: () => draftId,
  }), [isDirty, flushSave, draftId]);

  if (!thread) return null;

  return (
    <div
      style={{
        borderRadius: "0",
        border: "none",
        background: "hsl(var(--background))",
        overflow: "hidden",
        height: "100%",
        display: "flex", flexDirection: "column",
      }}
    >
      {/* Header line 1: From → To */}
      <div style={{
        display: "flex", alignItems: "center", gap: "0.5rem",
        fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))",
        padding: "0.3rem 1rem", borderBottom: "1px solid hsl(var(--border)/0.6)",
        flexWrap: "wrap", flexShrink: 0,
      }}>
        <span style={{ fontWeight: "600" }}>From:</span>
        {isLlcThread ? (
          // LLC identity is locked — no dropdown. Prevents accidentally
          // replying as the wrong entity or a shared/default sender.
          <span
            style={{ fontWeight: "600", color: llcIdentity?.ready ? "hsl(var(--foreground))" : "hsl(var(--destructive))" }}
            title={llcIdentity?.ready ? undefined : (llcIdentity?.reason || "Sending disabled")}
          >
            {llcIdentity?.ready
              ? `${llcIdentity.fromName} <${llcIdentity.fromEmail}>`
              : (llcIdentity?.fromName ? `${llcIdentity.fromName} — sending disabled` : "Sending disabled")}
          </span>
        ) : channel === "email" ? (
          <FromSelect
            value={fromEmail}
            onChange={(email) => {
              // Name and address switch together — never "Billing Department <njohnson@…>".
              setFromEmail(email);
              setFromName(fromNameForAddress(fromOptions, email, fromName));
            }}
            options={fromOptions}
          />
        ) : (
          <span style={{ fontWeight: "600", color: "hsl(var(--foreground))" }}>{userDisplayName}</span>
        )}
        <span style={{ opacity: 0.5 }}>→</span>
        <span style={{ fontWeight: "600" }}>To:</span>
        {channel === "email" ? (
          <RecipientAutocomplete
            multiple
            value={toEmail}
            onChange={v => setToEmail(v)}
            onPick={saveAsContact.rememberName}
            placeholder="recipient@example.com"
            inputStyle={{
              width: "100%", minWidth: "120px", border: "none", background: "transparent",
              fontSize: "0.6875rem", outline: "none", color: "hsl(var(--foreground))",
            }}
          />
        ) : (
          <span>{linkedContact?.phone || toEmail || "—"}</span>
        )}
        {channel === "email" && (
          <div style={{ display: "flex", gap: "0.4rem" }}>
            <button onClick={() => setShowCc(s => !s)} style={{ fontSize: "0.625rem", fontWeight: "600", color: showCc ? "hsl(var(--primary))" : "hsl(var(--muted-foreground))", background: "none", border: "none", cursor: "pointer" }}>CC</button>
            <button onClick={() => setShowBcc(s => !s)} style={{ fontSize: "0.625rem", fontWeight: "600", color: showBcc ? "hsl(var(--primary))" : "hsl(var(--muted-foreground))", background: "none", border: "none", cursor: "pointer" }}>BCC</button>
          </div>
        )}
      </div>

      {showCc && channel === "email" && (
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.3rem 1rem", borderBottom: "1px solid hsl(var(--border)/0.6)", flexShrink: 0 }}>
          <span style={{ fontSize: "0.6875rem", fontWeight: "600", color: "hsl(var(--muted-foreground))", width: "2rem" }}>CC:</span>
          <RecipientAutocomplete multiple value={cc} onChange={v => setCc(v)} onPick={saveAsContact.rememberName} placeholder="cc@example.com" inputStyle={{ width: "100%", border: "none", background: "transparent", fontSize: "0.6875rem", outline: "none", color: "hsl(var(--foreground))" }} />
        </div>
      )}
      {showBcc && channel === "email" && (
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.3rem 1rem", borderBottom: "1px solid hsl(var(--border)/0.6)", flexShrink: 0 }}>
          <span style={{ fontSize: "0.6875rem", fontWeight: "600", color: "hsl(var(--muted-foreground))", width: "2rem" }}>BCC:</span>
          <RecipientAutocomplete multiple value={bcc} onChange={v => setBcc(v)} onPick={saveAsContact.rememberName} placeholder="bcc@example.com" inputStyle={{ width: "100%", border: "none", background: "transparent", fontSize: "0.6875rem", outline: "none", color: "hsl(var(--foreground))" }} />
        </div>
      )}
      {channel === "email" && (
        <SaveAsContactOptions
          compact
          fields={[toEmail, cc, bcc]}
          ticked={saveAsContact.ticked}
          onToggle={saveAsContact.toggle}
        />
      )}
      {channel === "email" && (
        <ProtectedEmailToggle state={protection} onChange={setProtectedTicked} disabled={isReadOnly || sendMutation.isPending} />
      )}

      {channel === "email" && (
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.3rem 1rem", borderBottom: "1px solid hsl(var(--border)/0.6)", flexShrink: 0 }}>
          <span style={{ fontSize: "0.6875rem", fontWeight: "600", color: "hsl(var(--muted-foreground))", width: "3rem" }}>Subject:</span>
          <input
            value={subject}
            onChange={e => setSubject(e.target.value)}
            placeholder="Subject"
            style={{ flex: 1, border: "none", background: "transparent", fontSize: "0.75rem", outline: "none", color: "hsl(var(--foreground))" }}
          />
        </div>
      )}

      {isLlcThread && !llcIdentity?.ready && (
        <div style={{
          padding: "0.4rem 1rem", fontSize: "0.6875rem", flexShrink: 0,
          color: "hsl(var(--destructive))",
          background: "hsl(var(--destructive)/0.08)",
          borderBottom: "1px solid hsl(var(--border)/0.6)",
        }}>
          Sending disabled — {llcIdentity?.reason} Configure this LLC's sender before replying.
        </div>
      )}

      {channel === "email" && (
        <div style={{ flexShrink: 0 }}>
          <RichTextToolbar onExec={execCmd} />
        </div>
      )}

      {/* Body — fills remaining space in the popout.
          The `composer-editor-light` class turns the writing area into a
          fixed white / dark-text "light island" via a scoped <style> block
          below — the same approach GHLThreadPanel uses for rendering
          incoming email bodies. Done in CSS, NOT via inline color on the
          editor, so saved/sent innerHTML stays byte-identical. */}
      {channel === "email" ? (
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          className="composer-editor-light"
          onInput={e => setBodyHtml(e.currentTarget.innerHTML)}
          onFocus={() => setComposerFocused(true)}
          onBlur={() => setComposerFocused(false)}
          data-placeholder="Share your thoughts or attach a file…"
          style={{
            flex: 1, minHeight: "120px", overflowY: "auto",
            padding: "0.875rem 1rem",
            fontSize: "0.9375rem", lineHeight: "1.6",
            // No inline color: Chrome copies it into a <span> when lines are
            // joined with Backspace/Delete. Color comes from .composer-editor-light.
            outline: "none",
          }}
        />
      ) : (
        <textarea
          value={body}
          onChange={e => setBody(e.target.value)}
          onFocus={() => setComposerFocused(true)}
          onBlur={() => setComposerFocused(false)}
          placeholder="Type your message here…"
          style={{
            flex: 1, width: "100%", resize: "none",
            border: "none", background: "transparent",
            fontSize: "0.9375rem", lineHeight: "1.6",
            outline: "none", color: "hsl(var(--foreground))",
            padding: "0.875rem 1rem", boxSizing: "border-box",
            fontFamily: "inherit",
          }}
          onKeyDown={e => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && body.trim() && !isReadOnly) {
              e.preventDefault(); sendMutation.mutate();
            }
          }}
        />
      )}
      <style>{`
        [data-placeholder]:empty:before { content: attr(data-placeholder); color: hsl(var(--muted-foreground)); pointer-events: none; }
        /* Light "email canvas" for the composer writing area.
           Mirrors GHLThreadPanel's reading-pane approach so the quoted
           text (#555/#666) and the sender's black-on-white blocks that
           appear in replies/forwards stay readable in both the dark and
           light comms themes. Fixed hex values, NOT theme variables —
           !important is needed to defeat the pre-existing inline
           color: hsl(var(--foreground)) on the editor container. This is
           container styling only; nothing here lands in innerHTML. */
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

      {channel === "email" && (
        <div style={{ flexShrink: 0 }}>
          <AttachmentPreviewList attachments={attachments} onRemove={removeAttachment} />
        </div>
      )}

      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        gap: "0.5rem", padding: "0.5rem 0.625rem",
        borderTop: "1px solid hsl(var(--border)/0.6)",
        background: "hsl(var(--muted)/0.15)",
        flexShrink: 0,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.125rem" }}>
          <ActionIconButton
            onClick={() => fileInputRef.current?.click()}
            ariaLabel="Attach file"
            title="Attach file"
            disabled={isReadOnly}
          >
            <Paperclip style={actionIconStyle} />
          </ActionIconButton>
          <ActionIconButton
            onClick={() => imageInputRef.current?.click()}
            ariaLabel="Insert image"
            title="Insert image"
            disabled={isReadOnly}
          >
            <ImageIcon style={actionIconStyle} />
          </ActionIconButton>
          <ActionIconButton
            onClick={handleAiAssistClick}
            ariaLabel="AI assist (Beta)"
            title="AI assist — coming soon"
            goldHover
          >
            <Sparkles style={actionIconStyle} />
          </ActionIconButton>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={handleFileSelect}
          />
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: "none" }}
            onChange={handleFileSelect}
          />
          <span role="separator" aria-orientation="vertical" style={{
            display: "inline-block", width: "1px", height: "0.875rem",
            background: "hsl(var(--border))", margin: "0 0.25rem",
          }} />
          <ChannelToggle channel={channel} onChange={setChannel} />
          {channel === "sms" && (
            <span style={{ marginLeft: "0.5rem", fontSize: "0.6875rem", color: "hsl(var(--muted-foreground))" }}>
              {body.length}/160
            </span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.625rem" }}>
          <VoiceToTextButton
            onTranscript={handleVoiceTranscript}
            isDisabled={isReadOnly}
          />
          <button
            onClick={() => { if (!isReadOnly) sendMutation.mutate(); }}
            disabled={isReadOnly || (channel === "email" ? !bodyHtml : !body.trim()) || sendMutation.isPending || (isLlcThread && !llcIdentity?.ready)}
            title={isReadOnly ? READ_ONLY_MESSAGE : (isLlcThread && !llcIdentity?.ready ? llcIdentity?.reason : undefined)}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              gap: "0.5rem",
              padding: "11px 22px", borderRadius: "0.5rem",
              minHeight: "44px", minWidth: "96px",
              background: "hsl(var(--primary))",
              color: "hsl(var(--primary-foreground))",
              border: "none",
              fontSize: "0.875rem", fontWeight: "600",
              cursor: isReadOnly ? "not-allowed" : "pointer",
              opacity: (isReadOnly || (channel === "email" ? !bodyHtml : !body.trim()) || sendMutation.isPending || (isLlcThread && !llcIdentity?.ready)) ? 0.5 : 1,
              transition: "opacity 150ms ease, transform 100ms ease, box-shadow 150ms ease",
            }}
            onMouseEnter={(e) => { if (!e.currentTarget.disabled) e.currentTarget.style.boxShadow = "var(--comms-glow-gold)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.boxShadow = "none"; }}
            onMouseDown={(e) => { if (!e.currentTarget.disabled) e.currentTarget.style.transform = "scale(0.97)"; }}
            onMouseUp={(e) => { e.currentTarget.style.transform = "scale(1)"; }}
          >
            {sendMutation.isPending
              ? <Loader2 style={{ width: "1rem", height: "1rem", animation: "spin 0.8s linear infinite" }} />
              : <Send style={{ width: "1rem", height: "1rem" }} />}
            Send
          </button>
        </div>
      </div>
      {sendMutation.isError && (
        <p style={{ fontSize: "0.6875rem", color: "hsl(var(--destructive))", padding: "0.25rem 1rem", flexShrink: 0 }}>
          Error: {sendMutation.error?.message}
        </p>
      )}
    </div>
  );
});

export default ThreadComposer;
