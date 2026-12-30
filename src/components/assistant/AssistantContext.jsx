import React, { createContext, useContext, useState, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";
import { resolveScreenPath } from "./screenRoutes";
import { runProposal } from "@/lib/askAiActionsApi";
import {
  OPEN,
  loadPresence,
  nextPresence,
  savePresence,
} from "@/lib/assistantPresence";

// Display-only welcome. Marked with `welcome: true` so it is rendered in the
// thread but NEVER sent to the stateless edge function.
const WELCOME_MESSAGE = {
  role: "assistant",
  welcome: true,
  content:
    "Hi! I'm the CRM help assistant. I can walk you through how to do things in the CRM step by step, find the right screen or SOP, and help you troubleshoot. I only answer about the parts of the CRM your role can open. Ask me anything, and I can open the right screen for you while we talk.\n\nIf something needs action on your specific account or data, open a support ticket and a person will help.",
};

const ERROR_REPLY =
  "Sorry — I hit a snag reaching the assistant. Please try again, or open a ticket and a person will help.";

const AssistantContext = createContext(null);

export function useAssistant() {
  const ctx = useContext(AssistantContext);
  if (!ctx) {
    throw new Error("useAssistant must be used within an AssistantProvider");
  }
  return ctx;
}

// Reduce the persisted thread to the { role, content } turns the stateless
// function expects — excludes the display-only welcome and system chips.
function toOutgoing(messages) {
  return messages
    .filter((m) => !m.welcome && !m.chip && !m.proposal && (m.role === "user" || m.role === "assistant"))
    .map(({ role, content }) => ({ role, content }));
}

export function AssistantProvider({ children }) {
  const navigate = useNavigate();
  const [messages, setMessages] = useState([WELCOME_MESSAGE]);
  // Where the assistant sits: "bubble" | "open" | "docked". Read once, lazily,
  // so a blocked or empty localStorage just yields the first-visit bubble.
  const [presence, setPresenceState] = useState(() =>
    loadPresence(typeof window === "undefined" ? null : window.localStorage)
  );
  const isOpen = presence === OPEN;
  const [isSending, setIsSending] = useState(false);
  // Guard against overlapping sends.
  const sendingRef = useRef(false);
  // Mirror of the latest messages so async flows read fresh state without a
  // stale closure (sendMessage is a stable callback).
  const messagesRef = useRef([WELCOME_MESSAGE]);

  // Every messages mutation goes through here so the ref never drifts.
  const applyMessages = useCallback((updater) => {
    setMessages((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      messagesRef.current = next;
      return next;
    });
  }, []);

  // One writer for the state, so remembering it can never be forgotten at a
  // call site. Closing and dismissing both land on the edge tab, and that
  // choice is sticky: nothing here ever returns to the bubble.
  const applyPresence = useCallback((action) => {
    setPresenceState((current) => {
      const next = nextPresence(current, action);
      if (next !== current) {
        savePresence(typeof window === "undefined" ? null : window.localStorage, next);
      }
      return next;
    });
  }, []);

  const open = useCallback(() => applyPresence("open"), [applyPresence]);
  const close = useCallback(() => applyPresence("close"), [applyPresence]);
  const dismiss = useCallback(() => applyPresence("dismiss"), [applyPresence]);
  const toggle = useCallback(
    () => applyPresence(isOpen ? "close" : "open"),
    [applyPresence, isOpen]
  );

  // Co-navigation: for each navigate action, jump to the mapped route (panel
  // stays open) and drop a subtle system chip into the thread. Unmappable
  // screens are skipped silently.
  const processActions = useCallback(
    (actions) => {
      if (!Array.isArray(actions)) return;
      actions.forEach((action) => {
        if (action && action.type === "proposal") {
          // A card, never a save: the person must press Confirm.
          applyMessages((prev) => [...prev, { role: "assistant", content: action.heading, proposal: action, status: "pending" }]);
          return;
        }
        if (!action || action.type !== "navigate") return;
        const path = resolveScreenPath(action);
        if (!path) return;
        navigate(path);
        const label = action.label || "Opened screen";
        applyMessages((prev) => [...prev, { role: "system", chip: true, content: `→ ${label}` }]);
      });
    },
    [navigate, applyMessages]
  );

  const sendMessage = useCallback(
    async (text) => {
      const content = (text || "").trim();
      if (!content || sendingRef.current) return;

      sendingRef.current = true;
      setIsSending(true);

      const userMsg = { role: "user", content };
      const nextMessages = [...messagesRef.current, userMsg];
      applyMessages(nextMessages);
      const outgoing = toOutgoing(nextMessages);

      try {
        const { data, error } = await supabase.functions.invoke("ai-help-assistant", {
          body: { messages: outgoing },
        });
        if (error || !data || data.success === false || !data.reply) {
          applyMessages((prev) => [...prev, { role: "assistant", content: ERROR_REPLY }]);
        } else {
          applyMessages((prev) => [...prev, { role: "assistant", content: data.reply }]);
          processActions(data.actions);
        }
      } catch {
        applyMessages((prev) => [...prev, { role: "assistant", content: ERROR_REPLY }]);
      } finally {
        sendingRef.current = false;
        setIsSending(false);
      }
    },
    [applyMessages, processActions]
  );

  const setProposalStatus = useCallback((index, status) => {
    applyMessages((prev) => prev.map((m, i) => (i === index ? { ...m, status } : m)));
  }, [applyMessages]);

  const confirmProposal = useCallback(async (index) => {
    const m = messagesRef.current[index];
    if (!m || !m.proposal || m.status !== "pending") return;
    setProposalStatus(index, "working");
    const r = await runProposal(m.proposal);
    setProposalStatus(index, r.ok ? "done" : "pending");
    applyMessages((prev) => [...prev, { role: "assistant", content: r.message }]);
  }, [applyMessages, setProposalStatus]);

  const cancelProposal = useCallback((index) => {
    setProposalStatus(index, "cancelled");
    applyMessages((prev) => [...prev, { role: "assistant", content: "Okay, I did not save it." }]);
  }, [applyMessages, setProposalStatus]);

  const value = {
    confirmProposal,
    cancelProposal,
    messages,
    presence,
    isOpen,
    isSending,
    open,
    close,
    dismiss,
    toggle,
    sendMessage,
  };

  return <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>;
}
