import React from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { LifeBuoy } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import NewTicketForm from "./NewTicketForm";
import MyTicketsList from "./MyTicketsList";
import TicketDetail from "./TicketDetail";

export default function SupportPage() {
  const { ticketId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();

  // Detail view — /support/:ticketId
  if (ticketId) {
    return (
      <div className="p-4 sm:p-6">
        <TicketDetail />
      </div>
    );
  }

  const activeTab = searchParams.get("tab") === "mine" ? "mine" : "new";
  const setTab = (value) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", value);
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="p-4 sm:p-6">
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <LifeBuoy className="w-6 h-6 text-primary" />
            Help &amp; Support
          </span>
        }
        description="Open a support ticket or track the ones you've already submitted."
      />

      <Tabs value={activeTab} onValueChange={setTab} className="w-full">
        <TabsList className="mb-6">
          <TabsTrigger value="new">New Ticket</TabsTrigger>
          <TabsTrigger value="mine">My Tickets</TabsTrigger>
        </TabsList>
        <TabsContent value="new">
          <NewTicketForm />
        </TabsContent>
        <TabsContent value="mine">
          <MyTicketsList />
        </TabsContent>
      </Tabs>
    </div>
  );
}
