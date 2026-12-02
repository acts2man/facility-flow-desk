import React from "react";
import { Sparkles, PanelRightOpen } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useAssistant } from "@/components/assistant/AssistantContext";

// Launcher for the docked AI assistant. The chat itself lives in the
// layout-level DockedAssistant (so it persists across routes and can
// co-navigate); this tab just opens it.
//
// It deliberately does NOT open the panel by itself. It used to call open()
// in an unconditional effect, so landing on this tab once pinned the panel
// over every page in the CRM until it was closed by hand. Opening the
// assistant is the user's choice: the button below, the bottom-right bubble,
// or the right-edge tab.
export default function AskAILauncher() {
  const { open, isOpen } = useAssistant();

  return (
    <Card className="max-w-2xl">
      <CardContent className="py-8 flex flex-col items-center text-center gap-4">
        <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
          <Sparkles className="w-6 h-6 text-primary" />
        </div>
        <div className="space-y-1.5">
          <h3 className="text-lg font-semibold text-foreground">Ask the AI assistant</h3>
          <p className="text-sm text-muted-foreground max-w-md">
            Get answers about how the CRM works, troubleshoot an issue, or let the assistant
            open the right screen for you. It docks on the right and stays with you as you
            move around the app.
          </p>
        </div>
        <Button onClick={open}>
          <PanelRightOpen className="w-4 h-4 mr-2" />
          {isOpen ? "Assistant is open" : "Open Assistant"}
        </Button>
        <p className="text-xs text-muted-foreground">
          AI can make mistakes and can't see your live data yet. For account-specific issues, open a ticket.
        </p>
      </CardContent>
    </Card>
  );
}
