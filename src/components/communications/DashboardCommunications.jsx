import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { MessageSquare, User, Mail, Phone, Plus, Search, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { format } from "date-fns";
import ThreadView from "./ThreadView";
import ContactFormDialog from "./ContactFormDialog";
import { useThreadReadState } from "@/hooks/useThreadReadState";

const AVATAR_COLORS = [
  "bg-blue-500", "bg-green-500", "bg-purple-500", "bg-amber-500",
  "bg-rose-500", "bg-cyan-500", "bg-indigo-500", "bg-teal-500"
];

function avatarColor(id = "") {
  let n = 0;
  for (const c of id) n += c.charCodeAt(0);
  return AVATAR_COLORS[n % AVATAR_COLORS.length];
}

function initials(c) {
  const f = c.first_name?.[0] || "";
  const l = c.last_name?.[0] || "";
  return (f + l).toUpperCase() || "?";
}

export default function DashboardCommunications() {
  const { user } = useAuth();
  const { isThreadUnread } = useThreadReadState();
  const isAdmin = user?.role === "admin";
  const [activeTab, setActiveTab] = useState("conversations"); // "conversations" or "contacts"
  const [selectedThread, setSelectedThread] = useState(null);
  const [selectedContact, setSelectedContact] = useState(null);
  const [searchThreads, setSearchThreads] = useState("");
  const [searchContacts, setSearchContacts] = useState("");
  const [showAddContact, setShowAddContact] = useState(false);

  // Fetch all threads
  const { data: allThreads = [] } = useQuery({
    queryKey: ["dashboard-communication-threads"],
    queryFn: () => base44.entities.CommunicationThread.list("-last_message_at", 500),
  });

  // Fetch all contacts
  const { data: allContacts = [] } = useQuery({
    queryKey: ["dashboard-communication-contacts"],
    queryFn: () => base44.entities.CommunicationContact.list("-last_activity_at", 500),
  });

  // Filter threads: admin sees all, regular users see only assigned to them
  const visibleThreads = useMemo(() => {
    if (isAdmin) return allThreads;
    return allThreads.filter(t => t.assigned_to === user?.email || t.created_by === user?.email);
  }, [allThreads, isAdmin, user?.email]);

  // Search threads
  const filteredThreads = useMemo(() => {
    if (!searchThreads.trim()) return visibleThreads;
    const q = searchThreads.toLowerCase();
    return visibleThreads.filter(t =>
      t.subject?.toLowerCase().includes(q) ||
      t.department_key?.toLowerCase().includes(q)
    );
  }, [visibleThreads, searchThreads]);

  // Search contacts
  const filteredContacts = useMemo(() => {
    if (!searchContacts.trim()) return allContacts;
    const q = searchContacts.toLowerCase();
    return allContacts.filter(c =>
      `${c.first_name} ${c.last_name}`.toLowerCase().includes(q) ||
      c.email?.toLowerCase().includes(q) ||
      c.phone?.includes(q) ||
      c.company?.toLowerCase().includes(q)
    );
  }, [allContacts, searchContacts]);

  function handleSelectThread(thread) {
    setSelectedThread(thread);
    setSelectedContact(null);
    setActiveTab("conversations");
  }

  function handleSelectContact(contact) {
    setSelectedContact(contact);
    setSelectedThread(null);
  }

  function handleThreadUpdated() {
    setSelectedThread(null);
  }

  return (
    <div className="flex h-full min-h-0 gap-6 max-md:flex-col max-md:gap-3">
      {/* Left Sidebar: Threads & Contacts */}
      <div className="w-80 max-md:w-full max-md:max-h-[60vh] flex flex-col shrink-0 bg-card rounded-lg border border-border overflow-hidden">
        {/* Tabs */}
        <div className="flex border-b border-border shrink-0">
          {["conversations", "contacts"].map(tab => (
            <button
              key={tab}
              onClick={() => {
                setActiveTab(tab);
                setSelectedThread(null);
                setSelectedContact(null);
              }}
              className={`flex-1 py-2.5 text-xs font-medium capitalize transition-colors border-b-2
                ${activeTab === tab ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            >
              {tab === "conversations" ? (
                <div className="flex items-center justify-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5" />
                  Conversations
                </div>
              ) : (
                <div className="flex items-center justify-center gap-1.5">
                  <User className="w-3.5 h-3.5" />
                  Contacts
                </div>
              )}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="px-3 py-2.5 border-b border-border shrink-0">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
            <Input
              value={activeTab === "conversations" ? searchThreads : searchContacts}
              onChange={e => activeTab === "conversations" ? setSearchThreads(e.target.value) : setSearchContacts(e.target.value)}
              placeholder={activeTab === "conversations" ? "Search conversations…" : "Search contacts…"}
              className="pl-8 h-8 text-xs"
            />
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto">
          {activeTab === "conversations" ? (
            filteredThreads.length === 0 ? (
              <div className="flex items-center justify-center h-24 text-center text-muted-foreground text-xs">
                {searchThreads ? "No conversations match your search" : "No conversations yet"}
              </div>
            ) : (
              <div className="space-y-1 p-2">
                {filteredThreads.map(thread => {
                  // Get contact info from allContacts
                  const contact = allContacts.find(c => c.id === thread.contact_id);
                  const contactName = contact
                    ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || "Unknown Contact"
                    : "Unknown Contact";
                  
                  return (
                    <button
                      key={thread.id}
                      onClick={() => handleSelectThread(thread)}
                      className={`w-full text-left px-3 py-2 rounded-md transition-colors text-xs
                        ${selectedThread?.id === thread.id ? "bg-primary/10 border border-primary/20" : "hover:bg-muted/50"}
                        border border-transparent`}
                    >
                      <div className="flex items-start justify-between gap-2 mb-1">
                        <p className="font-medium text-foreground truncate">{contactName}</p>
                        {isThreadUnread(thread) && <div className="w-2 h-2 rounded-full bg-primary shrink-0 mt-0.5" />}
                      </div>
                      <div className="flex items-center gap-1.5 text-muted-foreground">
                        <Badge variant="outline" className="text-[10px] capitalize">{thread.department_key || "unassigned"}</Badge>
                        {thread.last_message_at && (
                          <span className="text-[10px]">{format(new Date(thread.last_message_at), "MMM d")}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <div className="space-y-1 p-2">
              {filteredContacts.length === 0 ? (
                <div className="flex items-center justify-center h-24 text-center text-muted-foreground text-xs">
                  {searchContacts ? "No contacts match your search" : "No contacts yet"}
                </div>
              ) : (
                filteredContacts.map(contact => (
                  <button
                    key={contact.id}
                    onClick={() => handleSelectContact(contact)}
                    className={`w-full text-left px-3 py-2 rounded-md transition-colors text-xs
                      ${selectedContact?.id === contact.id ? "bg-primary/10 border border-primary/20" : "hover:bg-muted/50"}
                      border border-transparent`}
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <div className={`w-6 h-6 rounded-full ${avatarColor(contact.id)} text-white text-[10px] font-bold flex items-center justify-center shrink-0`}>
                        {initials(contact)}
                      </div>
                      <p className="font-medium text-foreground truncate">{contact.first_name || contact.last_name ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() : "—"}</p>
                    </div>
                    <div className="flex items-center gap-1.5 text-muted-foreground ml-8">
                      {contact.email && <Mail className="w-3 h-3" />}
                      {contact.phone && <Phone className="w-3 h-3" />}
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        {activeTab === "contacts" && (
          <div className="px-2 py-2.5 border-t border-border shrink-0">
            <Button size="sm" onClick={() => setShowAddContact(true)} className="w-full gap-1.5 h-7 text-xs">
              <Plus className="w-3.5 h-3.5" />
              Add Contact
            </Button>
          </div>
        )}
      </div>

      {/* Right Panel: Thread or Contact Detail */}
      <div className="flex-1 min-w-0">
        {selectedThread ? (
          <ThreadView thread={selectedThread} onThreadUpdated={handleThreadUpdated} />
        ) : selectedContact ? (
          <Card className="h-full">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={`w-10 h-10 rounded-full ${avatarColor(selectedContact.id)} text-white font-bold flex items-center justify-center`}>
                    {initials(selectedContact)}
                  </div>
                  <div>
                    <CardTitle>{selectedContact.first_name || selectedContact.last_name ? `${selectedContact.first_name || ""} ${selectedContact.last_name || ""}`.trim() : "—"}</CardTitle>
                    {selectedContact.email && <p className="text-xs text-muted-foreground">{selectedContact.email}</p>}
                  </div>
                </div>
                <button onClick={() => setSelectedContact(null)} className="p-1 rounded hover:bg-muted">
                  <X className="w-4 h-4 text-muted-foreground" />
                </button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {selectedContact.phone && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Phone</p>
                  <p className="text-sm font-medium">{selectedContact.phone}</p>
                </div>
              )}
              {selectedContact.company && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Company</p>
                  <p className="text-sm font-medium">{selectedContact.company}</p>
                </div>
              )}
              {selectedContact.title && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Title</p>
                  <p className="text-sm font-medium">{selectedContact.title}</p>
                </div>
              )}
              {(selectedContact.tags || []).length > 0 && (
                <div>
                  <p className="text-xs text-muted-foreground mb-2">Tags</p>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedContact.tags.map(tag => (
                      <Badge key={tag} variant="secondary" className="text-xs">{tag}</Badge>
                    ))}
                  </div>
                </div>
              )}
              {selectedContact.notes && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Notes</p>
                  <p className="text-sm text-foreground">{selectedContact.notes}</p>
                </div>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="flex items-center justify-center h-full text-muted-foreground">
            <p className="text-sm">
              {activeTab === "conversations" ? "Select a conversation to view messages" : "Select a contact to view details"}
            </p>
          </div>
        )}
      </div>

      {/* Add Contact Dialog */}
      {showAddContact && (
        <ContactFormDialog onClose={() => setShowAddContact(false)} onSaved={() => setShowAddContact(false)} />
      )}
    </div>
  );
}