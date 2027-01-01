import * as React from "react";
import { useToast } from "@/components/ui/use-toast";
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast";

export function Toaster() {
  const { toasts, dismiss } = useToast();

  return (
    <ToastProvider>
      {/* dismiss() only marks a toast open:false; without this filter it stayed
          on screen until the 10-second timer removed it, so the X did nothing. */}
      {toasts.filter((t) => t.open !== false).map(function ({ id, title, description, action, open: _open, onOpenChange: _onOpenChange, ...props }) {
        // A toast with an action (e.g. "Open" for a new email) is clickable as a
        // whole, and using the action or the body clears it from the screen.
        const actionClick = action?.props?.onClick;
        const run = () => {
          try { actionClick?.(); } finally { dismiss(id); }
        };
        const wrappedAction = action && React.isValidElement(action)
          ? React.cloneElement(action, { onClick: run, role: "button", tabIndex: 0 })
          : action;
        return (
          <Toast key={id} {...props}>
            <div
              className={actionClick ? "grid cursor-pointer gap-1" : "grid gap-1"}
              onClick={actionClick ? run : undefined}
            >
              {title && <ToastTitle>{title}</ToastTitle>}
              {description && (
                <ToastDescription>{description}</ToastDescription>
              )}
            </div>
            {wrappedAction}
            <ToastClose onClick={() => dismiss(id)} aria-label="Close" />
          </Toast>
        );
      })}
      <ToastViewport />
    </ToastProvider>
  );
}
