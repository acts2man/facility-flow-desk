import React, { createContext, useContext, useState, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";
import { resolveScreenPath } from "./screenRoutes";

// Display-only welcome. Marked with `welcome: true` so it is rendered in the
// thread but NEVER sent to the stateless edge function.
const WELCOME_MESSAGE = {
  role: "assistant",
  welcome: true,
  content:
    "Hi! I'm the CRM help assistant. I can explain how the system works — billing, residents, placement, scheduling, and more — and help you troubleshoot. Ask me anything, and I can open the right screen for you while we talk.\n\nIf something needs action on your specific account or data, open a support ticket and a person will help.",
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
    .filter((m) => !m.welcome && !m.chip && (m.role === "user" || m.role === "assistant"))
    .map(({ role, content }) => ({ role, content }));
}

export function AssistantProvider({ children }) {
  const navigate = useNavigate();
  const [messages, setMessages] = useState([WELCOME_MESSAGE]);
  const [isOpen, setIsOpen] = useState(false);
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

  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);
  const toggle = useCallback(() => setIsOpen((v) => !v), []);

  // Co-navigation: for each navigate action, jump to the mapped route (panel
  // stays open) and drop a subtle system chip into the thread. Unmappable
  // screens are skipped silently.
  const processActions = useCallback(
    (actions) => {
      if (!Array.isArray(actions)) return;
      actions.forEach((action) => {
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

  const value = {
    messages,
    isOpen,
    isSending,
    open,
    close,
    toggle,
    sendMessage,
  };

  return <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>;
}
