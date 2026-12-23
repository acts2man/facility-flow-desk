import React from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { LifeBuoy } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import NewTicketForm from "./NewTicketForm";
import MyTicketsList from "./MyTicketsList";
import TicketDetail from "./TicketDetail";
import ManageQueue from "./ManageQueue";
import AskAILauncher from "./AskAILauncher";
import { useSupportAdmin } from "./supportAdmin";

export default function SupportPage() {
  const { ticketId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = useSupportAdmin();

  // Detail view — /support/:ticketId
  if (ticketId) {
    return (
      <div className="p-4 sm:p-6 max-md:!p-0">
        <TicketDetail />
      </div>
    );
  }

  const requestedTab = searchParams.get("tab");
  // "Ask AI" is the first / default tab. Only admins can land on the queue tab
  // (even via a hand-typed URL).
  const validTabs = isAdmin ? ["ai", "new", "mine", "queue"] : ["ai", "new", "mine"];
  const activeTab = validTabs.includes(requestedTab) ? requestedTab : "ai";
  const setTab = (value) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", value);
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="p-4 sm:p-6 max-md:!p-0">
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <LifeBuoy className="w-6 h-6 text-primary" />
            Help &amp; Support
          </span>
        }
        description="Ask the AI assistant, open a support ticket, or track the ones you've already submitted."
      />

      <Tabs value={activeTab} onValueChange={setTab} className="w-full">
        <TabsList className="mb-6">
          <TabsTrigger value="ai">Ask AI</TabsTrigger>
          <TabsTrigger value="new">New Ticket</TabsTrigger>
          <TabsTrigger value="mine">My Tickets</TabsTrigger>
          {isAdmin && <TabsTrigger value="queue">Manage Queue</TabsTrigger>}
        </TabsList>
        <TabsContent value="ai">
          <AskAILauncher />
        </TabsContent>
        <TabsContent value="new">
          <NewTicketForm />
        </TabsContent>
        <TabsContent value="mine">
          <MyTicketsList />
        </TabsContent>
        {isAdmin && (
          <TabsContent value="queue">
            <ManageQueue />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
