import GithubHandoffSettings from "@/components/support/GithubHandoffSettings";
import EngineeringQueue from "@/components/support/EngineeringQueue";
import RunEligibleTickets from "@/components/support/RunEligibleTickets";
import LiveTicketProgress from "@/components/support/LiveTicketProgress";
import ClaudeChatTrackerImport from "@/components/support/ClaudeChatTrackerImport";
import ChatTrackerSection from "@/components/support/ChatTrackerSection";
import { draftAssignmentFromChatTracker } from "@/lib/claudeChatTrackerIntake";
import ActivityLog from "@/components/support/ActivityLog";
import FollowupList from "@/components/support/FollowupList";
import React, { useState } from "react";
import { Link } from "react-router-dom";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/lib/AuthContext";
import { LockKeyhole } from "lucide-react";

export default function AIDeveloper() {
  const { actualUser, isImpersonating } = useAuth();
  const [tab, setTab] = useState("tickets");
  const [ticketFocus, setTicketFocus] = useState(null);
  const openTicketThread = (id, next) => {
    setTicketFocus({ id, tab: next.tab, target: next.target });
    setTab(next.tab);
  };
  const [assignmentDraft, setAssignmentDraft] = useState(null);
  if (isImpersonating || actualUser?.role !== "admin") {
    return (
      <div className="max-w-xl mx-auto py-20 text-center space-y-3">
        <LockKeyhole className="h-9 w-9 mx-auto text-muted-foreground" />
        <h1 className="text-xl font-semibold">Restricted workspace</h1>
        <p className="text-sm text-muted-foreground">Only a signed-in platform administrator can view this development console. It is unavailable during impersonation.</p>
      </div>
    );
  }

  const prepareFromTracker = (item) => {
    const draft = draftAssignmentFromChatTracker(item);
    setAssignmentDraft({ title: draft.title, request: draft.description.slice(0, 4000) });
    setTab("queue");
  };
  return (
    <div className="w-full max-w-[1440px] mx-auto py-1 space-y-6 text-[#12213a] dark:text-foreground">
      <div className="flex flex-wrap gap-4 justify-between items-start pt-5">
        <div>
          <h1 className="text-[23px] font-bold tracking-tight">AI Developer</h1>
          <p className="mt-1 text-sm text-[#7183a3] dark:text-muted-foreground max-w-2xl">
            Track help tickets, review work on hold, and follow engineering changes through release.
          </p>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList aria-label="AI Developer workspace" className="h-auto flex-wrap justify-start gap-1">
          <TabsTrigger value="tickets">Help Tickets</TabsTrigger>
          <TabsTrigger value="holds">On Hold</TabsTrigger>
          <TabsTrigger value="queue">Engineering Queue</TabsTrigger>
          <TabsTrigger value="chats">Chat Tracker</TabsTrigger>
          <TabsTrigger value="activity">Engineering Activity</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>

        <TabsContent value="tickets" className="space-y-4">
          <RunEligibleTickets />
          <LiveTicketProgress onOpenThread={openTicketThread} />
        </TabsContent>

        <TabsContent value="holds" className="space-y-4">
          <EngineeringQueue onHold initialFocus={ticketFocus?.tab === "holds" ? ticketFocus : null} />
          <FollowupList />
        </TabsContent>

        <TabsContent value="queue"><EngineeringQueue initialFocus={ticketFocus?.tab === "queue" ? ticketFocus : null} assignmentDraft={assignmentDraft} onDraftLoaded={() => setAssignmentDraft(null)} /></TabsContent>
        <TabsContent value="chats"><ChatTrackerSection /></TabsContent>
        <TabsContent value="activity"><ActivityLog /></TabsContent>

        <TabsContent value="settings" className="space-y-4">
          <GithubHandoffSettings />
          <ClaudeChatTrackerImport onPrepareAssignment={prepareFromTracker} />

        </TabsContent>
      </Tabs>

      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        <a href="https://github.com/acts2man/facility-flow-desk/pulls" target="_blank" rel="noopener noreferrer" className="underline">GitHub pull requests</a>
        <Link to="/system-health" className="underline">System health</Link>
      </div>
    </div>
  );
}
